'use strict'

// Vectors contain luminance, chroma and already weighted subregion offsets.
function distance(a, b) {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2
  return sum
}

// Hungarian assignment. Index zero is the root of each augmenting path.
function assign(rows, cols, cells, tiles, result) {
  const n = rows.length
  const cost = rows.map(i => Float64Array.from(cols, j => distance(cells[i].ft, tiles[j].ft)))
  const u = new Float64Array(n + 1), v = new Float64Array(n + 1)
  const owner = new Int32Array(n + 1), prev = new Int32Array(n + 1)
  const used = new Uint8Array(n + 1), slack = new Float64Array(n + 1)
  for (let i = 1; i <= n; i++) {
    owner[0] = i
    used.fill(0)
    slack.fill(Infinity)
    let j = 0
    do {
      used[j] = 1
      const row = owner[j], values = cost[row - 1]
      let step = Infinity, next = 0
      for (let k = 1; k <= n; k++) {
        if (used[k]) continue
        const d = values[k - 1] - u[row] - v[k]
        if (d < slack[k]) {
          slack[k] = d
          prev[k] = j
        }
        // Prefer a free column on ties, common with identical copies.
        if (slack[k] < step || (slack[k] === step && owner[next] && !owner[k])) {
          step = slack[k]
          next = k
        }
      }
      if (!Number.isFinite(step)) throw new Error('Invalid color features in mosaic assignment')
      for (let k = 0; k <= n; k++) {
        if (used[k]) {
          u[owner[k]] += step
          v[k] -= step
        } else slack[k] -= step
      }
      j = next
    } while (owner[j])
    while (j) {
      owner[j] = owner[prev[j]]
      j = prev[j]
    }
  }
  for (let j = 1; j <= n; j++) result[rows[owner[j] - 1]] = cols[j - 1]
}

// Bucket cell centers in grid units so the neighborhood graph stays local.
function neighbors(cells) {
  const width = cells.reduce((s, c) => s + c.w, 0) / cells.length
  const height = cells.reduce((s, c) => s + c.h, 0) / cells.length
  const bins = new Map(), links = cells.map(() => [])
  cells.forEach((c, i) => {
    const x = (c.x + c.w / 2) / width, y = (c.y + c.h / 2) / height
    const bx = Math.floor(x / 3), by = Math.floor(y / 3)
    for (let a = bx - 1; a <= bx + 1; a++) {
      for (let b = by - 1; b <= by + 1; b++) {
        for (const p of bins.get(a + ',' + b) || []) {
          const d2 = (p.x - x) ** 2 + (p.y - y) ** 2
          if (d2 >= 9) continue
          const weight = 4500 / Math.max(0.5, d2 * d2)
          links[i].push([p.i, weight])
          links[p.i].push([i, weight])
        }
      }
    }
    const key = bx + ',' + by
    if (!bins.has(key)) bins.set(key, [])
    bins.get(key).push({x, y, i})
  })
  return links
}

function spread(cells, tiles, order, result) {
  const ids = tiles.map((tile, i) => tile.hash ?? i)
  const unique = new Set(ids).size
  if (unique === ids.length || unique === 1) return
  const links = neighbors(cells)
  function penalty(i, tile, skip = -1) {
    let sum = 0
    for (const [j, w] of links[i]) if (j !== skip && ids[result[j]] === ids[tile]) sum += w
    return sum
  }
  // Exchange placements only if color error plus repetition penalty decreases.
  const window = order.length <= 1200 ? order.length : 512
  for (let pass = 0; pass < 8; pass++) {
    let changed = false
    for (let k = 0; k < order.length; k++) {
      const i = order[k], a = result[i], before = penalty(i, a)
      if (!before) continue
      const start = Math.max(0, Math.min(k - window / 2, order.length - window))
      let best = -1, gain = 1e-7
      for (let t = start; t < start + window; t++) {
        const j = order[t], b = result[j]
        if (ids[a] === ids[b]) continue
        const x = cells[i].ft, y = cells[j].ft
        let delta = 0
        for (let f = 0; f < x.length; f++) delta += 2 * (x[f] - y[f]) * (tiles[a].ft[f] - tiles[b].ft[f])
        const budget = before + penalty(j, b) - delta
        if (budget <= gain) continue
        const saved = budget - penalty(i, b, j) - penalty(j, a, i)
        if (saved > gain) {
          gain = saved
          best = j
        }
      }
      if (best >= 0) {
        result[i] = result[best]
        result[best] = a
        changed = true
      }
    }
    if (!changed) break
  }
}

module.exports = function match(cells, tiles) {
  const n = cells.length
  if (n !== tiles.length) throw new Error('Expected one tile per cell')
  if (!n) return []
  const byLight = items => items.map((_, i) => i).sort((i, j) => items[i].ft[0] - items[j].ft[0] || i - j)
  const rows = byLight(cells), cols = byLight(tiles), result = new Array(n)
  // Balanced luminance bands bound the cost matrix for large collections.
  const size = Math.ceil(n / Math.ceil(n / 1200))
  for (let i = 0; i < n; i += size) {
    assign(rows.slice(i, i + size), cols.slice(i, i + size), cells, tiles, result)
  }
  spread(cells, tiles, rows, result)
  return result
}
