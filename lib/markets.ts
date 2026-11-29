import type { Market } from "./types";

// DEMO DATA — curated, illustrative markets for the milestone demo.
// Prices, volumes and agent arguments are scripted, not live.
// Swap this module for a Polymarket/Kalshi adapter (see lib/providers.ts).

const labels = ["Aug 25", "Sep 01", "Sep 08", "Sep 15", "Sep 22", "Sep 29", "Oct 06", "Today"];
const hist = (m: number[], c: number[]) => labels.map((label, i) => ({ label, market: m[i], consensus: c[i] }));

export const MARKETS: Market[] = [
  {
    id: "fed-december-cut",
    question: "Will the Fed cut rates at its December 2026 meeting?",
    description:
      "Resolves YES if the Federal Reserve announces a reduction to the federal funds target range at its scheduled December 2026 FOMC meeting.",
    category: "Economy",
    platform: "Kalshi",
    marketProb: 0.68,
    change24h: 4,
    volume: "$8.4M",
    traders: 18420,
    resolves: "Dec 16, 2026",
    history: hist([0.52, 0.55, 0.54, 0.58, 0.61, 0.6, 0.64, 0.68], [0.55, 0.58, 0.6, 0.62, 0.65, 0.66, 0.69, 0.71]),
    signals: [
      { label: "Inflation trend", value: "Cooling", note: "Three softer core prints", tone: "up" },
      { label: "Labor market", value: "Loosening", note: "Hiring plans down two months running", tone: "up" },
      { label: "Key risk", value: "Services CPI", note: "Still above target", tone: "down" },
    ],
    summary:
      "The committee sees a modestly higher chance of a cut than the crowd. Cooling inflation and softer hiring push toward easing, but sticky services prices keep the call from being decisive.",
    keywords: ["fed", "rates", "fomc", "inflation", "powell", "cut", "cpi"],
    takes: {
      quinn: {
        prob: 0.76,
        headline: "The rate path is already turning lower",
        body:
          "The last three inflation prints lowered the six-month annualised core trend. Futures price about 68% today, but comparable soft-landing windows historically drifted toward 75% by the meeting.",
        evidence: ["Core PCE trend: 2.4%", "Futures-implied: 68%", "3 consecutive softer prints"],
        challenge: { to: "atlas", text: "Barbara, 'meeting-by-meeting' is boilerplate — they said the same thing before every cut in the last cycle. What specifically makes December different?" },
      },
      mara: {
        prob: 0.72,
        headline: "Officials are making room to move",
        body:
          "Recent speeches have shifted from restrictive-language defaults toward a more balanced view of employment risks. The change is subtle but consistent across the latest communication cycle.",
        evidence: ["4 balanced speeches", "Hiring plans cooling", "No new inflation shock"],
        challenge: { to: "rhea", text: "Glenn, you keep calling the downside 'visible', but the news flow has been one-directional for six weeks. Isn't the bigger risk under-reacting?" },
      },
      atlas: {
        prob: 0.64,
        headline: "The committee still has a wide escape hatch",
        body:
          "A December move is plausible, but the Fed has emphasised meeting-by-meeting optionality. One upside inflation surprise in November could push the decision into January.",
        evidence: ["Meeting-by-meeting guidance", "Services inflation sticky", "January remains live"],
        challenge: { to: "quinn", text: "Gilbert, your analogues are all soft landings. If November CPI surprises up, which of those historical windows still holds?" },
      },
      rhea: {
        prob: 0.69,
        headline: "Priced fairly — the downside is easy to see",
        body:
          "At current prices the crowd isn't overpaying for the cut. My concern is concentration: every bullish argument here rests on one more soft inflation print.",
        evidence: ["Single-point-of-failure: Nov CPI", "No binary catalyst this week", "Price inside model range"],
        challenge: { to: "mara", text: "Ida, 'balanced speeches' is a soft signal. How many of those officials actually vote this year?" },
      },
    },
  },
  {
    id: "ru-ua-ceasefire",
    question: "Will Russia and Ukraine agree to a 30-day ceasefire before 2027?",
    description:
      "Resolves YES if both governments publicly agree to a general ceasefire of at least 30 days that takes effect before January 1, 2027.",
    category: "World",
    platform: "Polymarket",
    marketProb: 0.29,
    change24h: 2,
    volume: "$9.6M",
    traders: 20940,
    resolves: "Dec 31, 2026",
    history: hist([0.34, 0.31, 0.3, 0.27, 0.26, 0.28, 0.27, 0.29], [0.3, 0.27, 0.26, 0.24, 0.23, 0.24, 0.24, 0.24]),
    signals: [
      { label: "Talks", value: "Stalled", note: "No date set for the next round", tone: "down" },
      { label: "Headline risk", value: "High", note: "Rumours move this market ~5 pts a week", tone: "neutral" },
      { label: "Time left", value: "11 weeks", note: "Little runway for a full agreement", tone: "down" },
    ],
    summary:
      "The committee sits below the crowd. Talks are stalled and the window is short; the market looks inflated by recurring ceasefire rumours that haven't converted.",
    keywords: ["russia", "ukraine", "ceasefire", "war", "talks", "peace", "kremlin", "kyiv"],
    takes: {
      quinn: {
        prob: 0.2,
        headline: "Rumours keep the price too high",
        body:
          "This market has spiked on ceasefire headlines at least six times this year and given back every gain. Fading those spikes has been the right trade each time.",
        evidence: ["6 rumour spikes, 0 conversions", "Avg spike: +7 pts", "11 weeks to resolution"],
        challenge: { to: "mara", text: "Ida, you're flagging new back-channel reports — we've seen that headline every month. What's different in the sourcing this time?" },
      },
      mara: {
        prob: 0.3,
        headline: "Back-channel chatter is picking up",
        body:
          "Several outlets report renewed mediator contact and softer rhetoric from both capitals. That doesn't mean a deal, but the tone is warmer than in August.",
        evidence: ["Mediator contact reported", "Softer official rhetoric", "Winter pressure building"],
        challenge: { to: "atlas", text: "Barbara, winter has forced pauses before. Why rule out a limited truce turning into a 30-day general one?" },
      },
      atlas: {
        prob: 0.22,
        headline: "The resolution bar is higher than it looks",
        body:
          "A YES needs both governments to publicly agree to a general 30-day ceasefire. Partial truces — energy infrastructure, prisoner exchanges — don't count, and those are the likelier outcomes.",
        evidence: ["Partial truces don't resolve YES", "Both parties must agree publicly", "No framework text exists"],
        challenge: { to: "rhea", text: "Glenn, you're anchoring near the crowd. Did you discount for how strict the resolution criteria are?" },
      },
      rhea: {
        prob: 0.25,
        headline: "Low, but fat-tailed",
        body:
          "Agreements in long wars often arrive suddenly. I'd stay below the crowd, but not by much — the tail risk of a surprise announcement is real.",
        evidence: ["Sudden-deal tail risk", "Crowd over-reacts to headlines", "Short window"],
        challenge: { to: "quinn", text: "Gilbert, 'zero conversions' is a small sample. Past rumours failing doesn't make the next one impossible." },
      },
    },
  },
  {
    id: "hottest-year-2026",
    question: "Will 2026 be the hottest year on record?",
    description:
      "Resolves YES if NASA's GISTEMP annual global mean surface temperature for 2026 is the highest in the record, per the January 2027 release.",
    category: "Climate",
    platform: "Kalshi",
    marketProb: 0.64,
    change24h: 1,
    volume: "$3.8M",
    traders: 8490,
    resolves: "Jan 15, 2027",
    history: hist([0.55, 0.57, 0.6, 0.61, 0.6, 0.62, 0.63, 0.64], [0.58, 0.6, 0.63, 0.65, 0.66, 0.67, 0.68, 0.69]),
    signals: [
      { label: "Year-to-date", value: "Near record", note: "Tracking just under the warmest year", tone: "up" },
      { label: "ENSO", value: "Warming", note: "El Niño odds rising into winter", tone: "up" },
      { label: "Key risk", value: "Dataset choice", note: "Datasets can disagree at the margin", tone: "down" },
    ],
    summary:
      "The committee leans yes, a little above the crowd. The year-to-date trend and a warming Pacific point to a record, but the margin is thin and depends on one dataset.",
    keywords: ["climate", "temperature", "hottest", "record", "nasa", "el nino", "heat", "warming"],
    takes: {
      quinn: {
        prob: 0.72,
        headline: "The trend line does the heavy lifting",
        body:
          "Year-to-date anomalies are within a few hundredths of a degree of the record, and late-year months have run warm in El Niño onset years.",
        evidence: ["YTD gap: ~0.03°C", "Warm Q4 in onset years", "Long-run trend +0.2°C/decade"],
        challenge: { to: "atlas", text: "Barbara, the dataset point cuts both ways — GISTEMP has historically run warmer than some others. Doesn't that help YES?" },
      },
      mara: {
        prob: 0.7,
        headline: "Every recent heat headline points one way",
        body:
          "Agency outlooks have moved toward El Niño conditions, and September brought several regional records. Coverage is starting to call it a 'likely record'.",
        evidence: ["ENSO outlook upgraded", "Regional September records", "Media consensus forming"],
        challenge: { to: "rhea", text: "Glenn, you keep warning about a cool December, but the outlooks lean warm. What's driving your caution?" },
      },
      atlas: {
        prob: 0.63,
        headline: "Read the fine print on the dataset",
        body:
          "This market resolves on GISTEMP specifically. Close calls can differ by dataset, and revisions in the January release occasionally reorder near-tied years.",
        evidence: ["Resolves on GISTEMP only", "Near-ties get revised", "Margin < measurement noise"],
        challenge: { to: "quinn", text: "Gilbert, 0.03°C is inside the uncertainty band. Your trend argument assumes the noise breaks your way." },
      },
      rhea: {
        prob: 0.66,
        headline: "Likely, but not as safe as it feels",
        body:
          "Three months is a long time for a margin this thin. A single cool month can erase the gap, so I'd hold slightly above the crowd rather than chase it.",
        evidence: ["3 months remaining", "Thin margin", "One cool month flips it"],
        challenge: { to: "mara", text: "Ida, media saying 'likely record' isn't evidence — it's the same data repackaged. Don't double count it." },
      },
    },
  },
  {
    id: "eu-ai-act-enforcement",
    question: "Will the EU issue a major AI Act enforcement action before 2027?",
    description:
      "Resolves YES if the European Commission or a national authority announces a fine or formal non-compliance decision under the EU AI Act against a company before January 1, 2027.",
    category: "Technology",
    platform: "Polymarket",
    marketProb: 0.43,
    change24h: -2,
    volume: "$5.1M",
    traders: 11380,
    resolves: "Dec 31, 2026",
    history: hist([0.5, 0.49, 0.47, 0.46, 0.45, 0.45, 0.45, 0.43], [0.44, 0.43, 0.42, 0.4, 0.4, 0.39, 0.39, 0.38]),
    signals: [
      { label: "Obligations live", value: "Partial", note: "General-purpose AI rules in force since 2025", tone: "neutral" },
      { label: "Regulator tone", value: "Guidance-first", note: "Focus on codes of practice", tone: "down" },
      { label: "Key risk", value: "Political push", note: "Pressure to show the Act has teeth", tone: "up" },
    ],
    summary:
      "The committee leans no. Rules are partly in force, but regulators are still in guidance mode and formal decisions take longer than a quarter to produce.",
    keywords: ["eu", "ai act", "regulation", "brussels", "fine", "commission", "enforcement", "ai"],
    takes: {
      quinn: {
        prob: 0.36,
        headline: "First fines take years, not months",
        body:
          "Under GDPR, the first major fines arrived well over a year after rules took effect. Formal proceedings typically run multiple quarters from opening to decision.",
        evidence: ["GDPR first major fine: ~18 months", "Avg proceeding: 3+ quarters", "No open formal cases reported"],
        challenge: { to: "mara", text: "Ida, 'pressure to show teeth' was also the story for GDPR in 2018. It didn't speed anything up." },
      },
      mara: {
        prob: 0.44,
        headline: "The political appetite is there",
        body:
          "Officials have publicly hinted that early enforcement is coming, and civil-society groups have filed complaints. A symbolic first decision would be politically useful.",
        evidence: ["Public hints from officials", "Formal complaints filed", "Symbolic-case incentive"],
        challenge: { to: "atlas", text: "Barbara, a national authority could move faster than Brussels. Are you only counting Commission actions?" },
      },
      atlas: {
        prob: 0.35,
        headline: "The procedure is the bottleneck",
        body:
          "Most enforcement powers over general-purpose models phase in over time, and the Commission has prioritised codes of practice. A fine requires a full procedure with right of reply.",
        evidence: ["Phased enforcement powers", "Codes-of-practice first", "Right of reply adds months"],
        challenge: { to: "quinn", text: "Gilbert, the GDPR analogy is imperfect — the AI Office is centralised, which can be faster than 27 regulators." },
      },
      rhea: {
        prob: 0.4,
        headline: "Watch the definition of 'major'",
        body:
          "A small national decision might technically satisfy resolution, which adds YES tail risk. Still, nothing in the pipeline looks close.",
        evidence: ["Resolution includes national actions", "Ambiguous 'major' threshold", "Empty visible pipeline"],
        challenge: { to: "atlas", text: "Barbara, you're ignoring that any national authority counts. One small decision anywhere resolves YES." },
      },
    },
  },
];

export function getMarket(id: string): Market | undefined {
  return MARKETS.find((m) => m.id === id);
}
