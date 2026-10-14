import type { Agent, AgentId } from "./types";

export const AGENTS: Record<AgentId, Agent> = {
  quinn: {
    id: "quinn",
    name: "Quinn",
    role: "Quantitative analyst",
    initials: "QN",
    color: "#b5489a",
    weight: 0.3,
    brief: "Reads prices, base rates, order-book depth and historical analogues. Thinks in numbers.",
  },
  mara: {
    id: "mara",
    name: "Mara",
    role: "News & sentiment",
    initials: "MR",
    color: "#e0703a",
    weight: 0.25,
    brief: "Scans breaking news and public sentiment for shifts the price hasn't absorbed yet.",
  },
  atlas: {
    id: "atlas",
    name: "Atlas",
    role: "Domain specialist",
    initials: "AT",
    color: "#2a8a9a",
    weight: 0.25,
    brief: "Knows the rules of the game: institutions, procedures, resolution criteria, regulation.",
  },
  rhea: {
    id: "rhea",
    name: "Rhea",
    role: "Risk & calibration",
    initials: "RH",
    color: "#4a4466",
    weight: 0.2,
    brief: "The committee skeptic. Stress-tests every claim and checks for overconfidence.",
  },
  scout: {
    id: "scout",
    name: "Scout",
    role: "Your sources",
    initials: "SC",
    color: "#c9971c",
    weight: 0.15,
    brief: "Reads only the Reddit communities and X accounts you follow, and argues from them.",
    proOnly: true,
  },
};

export const CORE_AGENTS: AgentId[] = ["quinn", "mara", "atlas", "rhea"];
