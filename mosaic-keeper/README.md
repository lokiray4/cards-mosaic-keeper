# Mosaic Keeper · 藏影拼图

用一整组真实照片，拼出一张远看是人像、近看是收藏的马赛克海报。

**每个选中的文件都出现一次。** 假如同款卡片有 5 份图片，海报就给它们保留 5 个位置。即使内容完全相同，程序也会把这些文件分别计入，并尽量错开相邻的重复图案。

## 在 Codex 里使用

下载并解压仓库，把含有 `SKILL.md` 的目录命名为 `mosaic-keeper`。在 Codex 中打开该目录，让它读取 `SKILL.md`，将技能安装到你的个人技能目录。安装后，在新对话中可以直接提出这样的请求。

> 请用 $mosaic-keeper，把「全部卡片正面图片」里的所有照片各用一次，以我附上的照片为主图，做一张 9∶16 的马赛克海报。保留五官和球衣号码，给我高清图和手机预览。

如果只想拼一个系列，请指明筛选规则。也可以一次给出几组“素材目录、主照片、输出名称”，让 Codex 逐组制作。

## 在终端使用

先把主照片和素材目录准备好。将终端切到项目根目录。已有兼容的 Codex 内置环境时可以直接运行脚本。独立使用时准备 Node.js 20.9 或更新版本，并安装依赖。

```sh
npm install
```

以下示例假定 `photos` 文件夹和 `portrait.jpg` 位于项目的上一级。将路径改为自己的文件位置。先清点素材。

```sh
node scripts/mosaic.cjs --tiles "../photos" --target "../portrait.jpg" --count
```

制作一张 9∶16 的海报。输出目录由工具新建。再次运行时可以换一个名字，保留上一版成品。

```sh
node scripts/mosaic.cjs --tiles "../photos" --target "../portrait.jpg" --out "../my-poster" --ratio 9:16 --focus 0.50,0.28,0.17,0.12
```

| 输出 | 用途 |
| --- | --- |
| `poster.jpg` | 高清 JPEG，默认长边 12800 像素，300 DPI，sRGB |
| `preview.jpg` | 便于分享和手机浏览，长边至多 3072 像素 |
| `placements.json` | 本地核对清单，记录总数、每个文件的相对名称、旋转角度和格子位置 |

## 让构图适合你的照片

| 参数 | 示例与含义 |
| --- | --- |
| `--tiles` | 可重复指定目录或单个文件。自动遍历子目录。 |
| `--match "_Denmark_"` | 仅使用文件名包含此片段的图片，忽略大小写。省略时使用全部。 |
| `--ratio 9:16` | 居中裁切主图。省略时跟随主图的方向和比例。 |
| `--long-edge 1800` | 快速试排。定稿时去掉该参数，或指定 256 至 16384 之间的整数。 |
| `--focus x,y,rx,ry,s` | 保护主体。前两项为椭圆中心，后两项为横、纵半径，均按裁切后画布比例表示，左上角为原点。最后一项为强度，默认 1。可多次使用。 |
| `--rotate turns.json` | 在自动识别的方向上再顺时针旋转指定小图。文件内容如 `{"team/card.jpg":90}`，键与清单一致，角度可取 0、90、180、270。 |

例如人脸中心位于画面宽度的一半、高度的四分之一时，可以先试 `--focus 0.5,0.25,0.15,0.10`。还可以附加 `--focus 0.55,0.60,0.09,0.06,0.65`，减淡队徽附近的小图纹理。直接运行脚本时由你指定焦点，在 Codex 中可以请它看图后选择。

## 选图与排版规则

- 接收 JPEG、PNG、WebP、TIFF、GIF、AVIF、HEIC 和 HEIF 文件，动图只用首帧。实际解码能力取决于本机，macOS 上会在需要时调用 `sips` 读取 HEIC 和 HEIF。解码失败会报告错误。
- 自动排除主图本身、隐藏项、目录内的符号链接和本工具标记的成品目录。通过重叠目录重复选择同一路径时只计一次。不同路径的同图副本会各占一格。
- 按小图方向安排格子，根据亮度、色彩和局部明暗匹配位置，再融合真实主图，保留人物神态。小图等比缩放并完整放入格子，素材数量较少时每格更大。
- 程序在本机处理图片。建议将素材和结果放在项目外。位置清单含文件名，分享海报时可只选 JPEG。高清渲染需要更多内存，必要时用 `--long-edge 6400` 降低开销。

## How to use it in English

Ask Codex to use `$mosaic-keeper` with a folder of tiles and a target photo. Every selected file gets one placement, including separate files with identical pixels. The tool produces a poster, a smaller preview and a placement map. Run `node scripts/mosaic.cjs --help` for the English command reference.
