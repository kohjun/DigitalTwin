/** Visual presets in metres. They do not change the crowd engine's walking model. */
export const humanKinds = [
  "boy", "girl", "teenBoy", "teenGirl", "man", "woman", "olderMan", "olderWoman",
] as const;
export type HumanKind = typeof humanKinds[number];

type HumanProfile = {
  label: string;
  height: number;
  skin: string;
  hair: string;
  top: string;
  trousers: string;
};

export const humanProfiles: Record<HumanKind, HumanProfile> = {
  boy: { label: "어린이 남아", height: 1.24, skin: "#e8b994", hair: "#41352e", top: "#dd9438", trousers: "#45566b" },
  girl: { label: "어린이 여아", height: 1.19, skin: "#f0c8ab", hair: "#523b2e", top: "#ce6657", trousers: "#54566f" },
  teenBoy: { label: "청소년 남성", height: 1.63, skin: "#c99473", hair: "#2b2729", top: "#4c907e", trousers: "#324555" },
  teenGirl: { label: "청소년 여성", height: 1.56, skin: "#e9bc9c", hair: "#362a29", top: "#7183a6", trousers: "#373644" },
  man: { label: "성인 남성", height: 1.76, skin: "#eac5aa", hair: "#49362d", top: "#507698", trousers: "#394254" },
  woman: { label: "성인 여성", height: 1.65, skin: "#cd9978", hair: "#352820", top: "#a95842", trousers: "#46403f" },
  olderMan: { label: "남성 어르신", height: 1.69, skin: "#d9a584", hair: "#aaa8a3", top: "#596a49", trousers: "#5a5049" },
  olderWoman: { label: "여성 어르신", height: 1.58, skin: "#e5bd9e", hair: "#c8c6bf", top: "#805d7a", trousers: "#47434d" },
};
