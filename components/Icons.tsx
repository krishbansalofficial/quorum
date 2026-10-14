type P = { size?: number };
const base = (size = 16) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
});

export const Compass = ({ size }: P) => (<svg {...base(size)}><circle cx="12" cy="12" r="9" /><path d="m15.5 8.5-2 5-5 2 2-5z" /></svg>);
export const Book = ({ size }: P) => (<svg {...base(size)}><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z" /><path d="M4 19V5" /></svg>);
export const Users = ({ size }: P) => (<svg {...base(size)}><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6.5 6.5 0 0 1 3.5 6" /></svg>);
export const Arrow = ({ size }: P) => (<svg {...base(size)}><path d="M5 12h14M13 6l6 6-6 6" /></svg>);
export const ArrowUR = ({ size }: P) => (<svg {...base(size)}><path d="M7 17 17 7M8 7h9v9" /></svg>);
export const Back = ({ size }: P) => (<svg {...base(size)}><path d="M19 12H5M11 6l-6 6 6 6" /></svg>);
export const Clock = ({ size }: P) => (<svg {...base(size)}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>);
export const Bars = ({ size }: P) => (<svg {...base(size)}><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></svg>);
export const Check = ({ size }: P) => (<svg {...base(size)}><path d="m5 12 4.5 4.5L19 7" /></svg>);
export const Search = ({ size }: P) => (<svg {...base(size)}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>);
export const Spark = ({ size }: P) => (<svg {...base(size)}><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" /></svg>);
export const Pulse = ({ size }: P) => (<svg {...base(size)}><path d="M3 12h4l3-7 4 14 3-7h4" /></svg>);
export const Doc = ({ size }: P) => (<svg {...base(size)}><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M9 12h6M9 16h6" /></svg>);
export const Trend = ({ size }: P) => (<svg {...base(size)}><path d="m3 17 6-6 4 4 8-8" /><path d="M15 7h6v6" /></svg>);
export const Down = ({ size }: P) => (<svg {...base(size)}><path d="m3 7 6 6 4-4 8 8" /><path d="M15 17h6v-6" /></svg>);
export const Minus = ({ size }: P) => (<svg {...base(size)}><path d="M5 12h14" /></svg>);
export const Lock = ({ size }: P) => (<svg {...base(size)}><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>);
export const Plus = ({ size }: P) => (<svg {...base(size)}><path d="M12 5v14M5 12h14" /></svg>);
export const X = ({ size }: P) => (<svg {...base(size)}><path d="M6 6l12 12M18 6 6 18" /></svg>);
export const Play = ({ size }: P) => (<svg {...base(size)}><path d="M7 5v14l12-7z" fill="currentColor" /></svg>);
export const Reply = ({ size }: P) => (<svg {...base(size)}><path d="M9 14 4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 6 6v4" /></svg>);
export const Star = ({ size }: P) => (<svg {...base(size)}><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" /></svg>);
