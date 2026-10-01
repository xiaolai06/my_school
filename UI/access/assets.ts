/** Copy campus/ and robot/ to public/orulink/. Native image dimensions are retained. */
export const orulinkAssets = {
  appHeaderCampus: {"publicUrl": "/orulink/campus/app-header-campus.webp", "width": 2172, "height": 724, "objectFit": "cover", "objectPosition": "50% 84%"},
  sidebarCampusFooter: {"publicUrl": "/orulink/campus/sidebar-campus-footer.webp", "width": 1536, "height": 1024, "objectFit": "contain", "objectPosition": "50% 100%"},
  dashboardHeroCampus: {"publicUrl": "/orulink/campus/dashboard-hero-campus.webp", "width": 2222, "height": 708, "objectFit": "cover", "objectPosition": "50% 58%"},
  authCampus: {"publicUrl": "/orulink/campus/auth-campus.webp", "width": 1469, "height": 1071, "objectFit": "cover", "objectPosition": "50% 50%"},
  robotDashboard: {"publicUrl": "/orulink/robot/robot-dashboard.webp", "width": 1145, "height": 1374, "objectFit": "contain", "objectPosition": "50% 50%"},
  robotAssistant: {"publicUrl": "/orulink/robot/robot-assistant.webp", "width": 1254, "height": 1254, "objectFit": "contain", "objectPosition": "50% 50%"},
  robotDevice: {"publicUrl": "/orulink/robot/robot-device.webp", "width": 1422, "height": 1106, "objectFit": "contain", "objectPosition": "50% 50%"},
  robotAuth: {"publicUrl": "/orulink/robot/robot-auth.webp", "width": 1145, "height": 1374, "objectFit": "contain", "objectPosition": "50% 50%"},
  robotListening: {"publicUrl": "/orulink/robot/robot-listening.webp", "width": 1254, "height": 1254, "objectFit": "contain", "objectPosition": "50% 50%"},
  robotThinking: {"publicUrl": "/orulink/robot/robot-thinking.webp", "width": 1254, "height": 1254, "objectFit": "contain", "objectPosition": "50% 50%"},
  robotSpeaking: {"publicUrl": "/orulink/robot/robot-speaking.webp", "width": 1254, "height": 1254, "objectFit": "contain", "objectPosition": "50% 50%"},
} as const;
export type OrulinkAssetKey = keyof typeof orulinkAssets;
