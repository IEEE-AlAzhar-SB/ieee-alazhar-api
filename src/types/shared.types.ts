export const TECHNICAL_TRACK_GROUPS = {
  "cs-fundamentals": [
    "c language",
    "c++",
    "python",
    "java",
    "problem solving",
    "advanced programming",
  ],
  "software-development": ["front end", "back end", "ui/ux", "flutter"],
  "systems-and-data": [
    "ai",
    "data science",
    "data analysis",
    "cloud & devops",
    "linux administration",
    "software testing",
    "cyber security",
    "network",
  ],
  engineering: [
    "embedded systems",
    "robotics",
    "power distribution",
    "scientific research",
    "automation & control",
    "digital ic",
    "iot",
    "pcb design",
  ],
} as const;

export type TechnicalTrackGroup = keyof typeof TECHNICAL_TRACK_GROUPS;
