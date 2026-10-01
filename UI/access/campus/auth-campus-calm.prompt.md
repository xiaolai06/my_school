# 认证页背景生成记录

- 日期：2026-10-02
- 方式：内置 image_gen（未使用 CLI 或 API 密钥）
- 图片：`auth-campus-calm.png`，生成原生尺寸见 `../asset-manifest.json`
- 参考：原版 `auth-campus.webp` 的校园建筑语言与插画风格
- 使用位置：登录、注册、重置密码，共用同一背景与蓝色主题
- 前景文字、机器人、表单、气泡均由网页独立渲染，不在背景图片内
- 原版图片保留；新图片由资源清单发布至 Web public 目录，不做二次裁切或压缩

## 最终生成提示词

Use case: stylized-concept.
Asset type: full-screen university campus background image for an existing Chinese desktop login, registration and password reset website. Generate only the background scenery, not a UI mockup.
Reference image: the provided campus image is a reference for the pale stone university architecture, blue roofs/windows, welcoming sunny mood and polished soft 3D illustration style. Redesign the composition to be much quieter behind foreground interface content.
Composition: wide 16:9 landscape, ideally 2048x1152 native. Open airy campus plaza and spacious pale blue sky. Put a restrained small cluster of recognizable campus buildings and a modest distant clock tower in a narrow lower-center horizon band around 72%-83% of image height. A broad clean pale stone walkway occupies the bottom. A few small green trees sit only at the far left and far right lower edges, with subdued detail.
CRITICAL UI safe areas: upper-left branding at x4%-22%, y3%-12%; left hero title and vertical feature text at x7%-43%, y20%-72%; robot will be an independent foreground image at x25%-37%, y60%-88%; glass form card at x62%-94%, y17%-85%. Keep these areas smooth, light, and low contrast. In particular, no nearby tall trees, window grids, branches, clock towers, lawn stripes, or bright yellow foliage behind the left copy or right form card. The right form area should mainly see a calm pale blue sky transitioning gently into an unobtrusive cool stone ground. Architecture should remain small and distant, below the text zones and away from the form safe area.
Lighting: bright clear natural daylight, youthful campus atmosphere, soft shadows. Palette: light sky blue, ivory stone, restrained green at edge landscaping. Clear image with natural atmospheric depth, not a white fog or faded opacity effect. No dramatic clouds, giant focal object, special decorative objects or scenic clutter.
Absolutely no text, logos, letters, UI, cards, speech bubbles, robots, people, vehicles, futuristic objects, floating orbs, watermarks or borders. Foreground robot and all text are added separately by React. 
