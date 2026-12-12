export const TECHNICAL_TRACK_GROUPS = {
  "cs-fundamentals": [
    "advanced programming",
    "c language",
    "c++",
    "java",
    "problem solving",
    "python",
  ],
  "software-development": [
    "back end",
    "flutter",
    "front end",
    "ui/ux",
  ],
  "systems-and-data": [
    "ai",
    "cloud & devops",
    "cyber security",
    "data analysis",
    "data science",
    "linux administration",
    "network",
    "software testing",
  ],
  engineering: [
    "automation & control",
    "digital ic",
    "embedded systems",
    "iot",
    "pcb design",
    "power distribution",
    "robotics",
    "scientific research",
  ],
} as const;

export type TechnicalTrackGroup = keyof typeof TECHNICAL_TRACK_GROUPS;
