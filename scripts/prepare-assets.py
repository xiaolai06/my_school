"""
从 UI/background 读取原始 PNG 素材，生成 Web 端可直接使用的资源。

输出到 apps/web/src/assets/：
  - *.webp   首选格式（体积最小，robot-* 保留 alpha 通道）
  - *.png    回退格式（已做无损压缩）

命名保持一致，便于 <picture> 组件做格式回退。
原图仅 1672x941 / 1254x1254，不做放大，避免插值失真。

用法: python scripts/prepare-assets.py
"""
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "UI" / "background"
DST = ROOT / "apps" / "web" / "src" / "assets"

# 机器人 IP 需要 alpha 通道；背景图不需要
ALPHA_STEMS = frozenset(
    {
        "robot-01-waving-fullbody",
        "robot-02-jumping-playful",
        "robot-03-holding-phone-qrcode",
        "robot-04-holding-checklist",
    }
)

# 允许的素材扩展名，白名单之外的输入一律忽略（防止路径穿越 / 意外处理其它文件）
ALLOWED_SUFFIXES = frozenset({".png"})


def human(num_bytes: int) -> str:
    return f"{num_bytes / 1024:8.1f} KB"


def collect_sources() -> list[Path]:
    """列出 SRC 下第一层的 PNG 素材，按名称排序。"""
    if not SRC.is_dir():
        raise FileNotFoundError(f"素材源目录不存在: {SRC}")
    return sorted(
        p
        for p in SRC.iterdir()
        if p.is_file() and p.suffix.lower() in ALLOWED_SUFFIXES
    )


def emit(stem: str, src: Path) -> tuple[int, int, int]:
    """把一张源图导出为 PNG + WebP，返回 (源大小, png 大小, webp 大小)。"""
    keep_alpha = stem in ALPHA_STEMS

    with Image.open(src) as im:
        im.load()  # 关闭文件句柄前把像素读入内存

        if not keep_alpha and im.mode in ("RGBA", "LA", "P"):
            im = im.convert("RGB")

        png_out = DST / f"{stem}.png"
        im.save(png_out, format="PNG", optimize=True, compress_level=9)

        webp_out = DST / f"{stem}.webp"
        im.save(webp_out, format="WEBP", quality=88, method=6)

    return src.stat().st_size, png_out.stat().st_size, webp_out.stat().st_size


def main() -> int:
    try:
        sources = collect_sources()
    except (FileNotFoundError, OSError) as exc:
        print(f"[prepare-assets] 失败: {exc}", file=sys.stderr)
        return 1

    if not sources:
        print("[prepare-assets] 源目录内没有可处理的 PNG 素材。")
        return 0

    DST.mkdir(parents=True, exist_ok=True)

    rows: list[tuple[str, int, int, int]] = []
    total_before = 0
    total_after = 0

    for src in sources:
        try:
            before, png_size, webp_size = emit(src.stem, src)
        except (OSError, ValueError) as exc:
            print(f"[prepare-assets] 跳过 {src.name}: {exc}", file=sys.stderr)
            continue
        rows.append((src.stem, before, png_size, webp_size))
        total_before += before
        total_after += png_size + webp_size

    print(f"{'asset':<36}{'source':>11}{'png':>11}{'webp':>11}")
    print("-" * 69)
    for stem, before, png_size, webp_size in rows:
        print(f"{stem:<36}{human(before)}{human(png_size)}{human(webp_size)}")
    print("-" * 69)
    print(f"\n处理 {len(rows)} 张，输出 {len(rows) * 2} 个文件")
    print(f"原图合计      : {total_before / 1024 / 1024:6.1f} MB")
    print(f"WebP 合计     : {sum(w for _, _, _, w in rows) / 1024 / 1024:6.1f} MB")
    print(f"单张 WebP 均值: {sum(w for _, _, _, w in rows) / len(rows) / 1024:6.0f} KB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
