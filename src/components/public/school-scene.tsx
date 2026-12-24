/**
 * A drawing of a school morning, for the banner while the school has no photo of its own (a published album cover replaces
 * it). It shows no real place: only the name on the board comes from settings. Decorative, so hidden from screen readers.
 * Light falls from the left: every form has its shaded side on the right.
 */
const WALL = "#fbe9c8";
const WALL_DARK = "#edd1a0";
const BRICK = "#b4472f";
const BRICK_DARK = "#8f3524";
const GLASS = "#3f6f8f";

function Tree({ x, y, s = 1, far }: { x: number; y: number; s?: number; far?: boolean }) {
  const [a, b, c, t] = far ? ["#a9cfae", "#9cc5a3", "#b5d8b8", "#a99c86"] : ["#3f8a4c", "#2f7040", "#5aa45c", "#7a5236"];
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <path d="M-7 0C-5-30-6-52-10-74L-2-66 3-88 8-64 16-72C9-50 8-28 10 0Z" fill={t} />
      <path d="M-62-92c-10-28 14-50 34-46 4-26 42-34 58-12 26-6 46 18 36 42 14 22-8 44-32 36-18 16-46 14-56-2-24 8-48-2-40-18Z" fill={a} />
      <path d="M66-108c14 22-8 44-32 36-18 16-46 14-56-2-6 2-13 3-19 2 34-6 82-10 107-36Z" fill={b} />
      <path d="M-46-112c4-14 18-20 30-16 6-14 24-18 36-10-14 2-22 8-26 18-14-4-28-2-40 8Z" fill={c} />
    </g>
  );
}

function Child({ x, y, s = 1, top, bag, skirt, hair = "#2a1d18", skin = "#b9784f", flip }: { x: number; y: number; s?: number; top: string; bag: string; skirt?: boolean; hair?: string; skin?: string; flip?: boolean }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${flip ? -s : s} ${s})`}>
      <ellipse cx="2" cy="1" rx="17" ry="3.5" fill="#1d3b2a" opacity=".22" />
      <path d={skirt ? "M-5-22-7-3M5-22 8-3" : "M-4-24-9-3M4-24 9-3"} stroke={skirt ? skin : "#26406e"} strokeWidth={skirt ? 4 : 6} strokeLinecap="round" />
      <path d="M-11-1h7M6-1h7" stroke="#241f1f" strokeWidth="4" strokeLinecap="round" />
      <rect x="-17" y="-51" width="12" height="21" rx="4" fill={bag} />
      <path d="M-8-52Q0-57 8-52L10-26H-10Z" fill={top} />
      {skirt && <path d="M-9-31H9L14-15H-14Z" fill="#26406e" />}
      <path d="M7-49 13-34" stroke={top} strokeWidth="5" strokeLinecap="round" />
      <circle cx="13.5" cy="-32" r="2.6" fill={skin} />
      <circle cx="1" cy="-64" r="9.5" fill={skin} />
      <path d="M-9-62C-11-77 9-80 11-67 4-66-1-69-4-65L-5-59Z" fill={hair} />
      {skirt && <path d="M-8-66C-16-64-14-54-11-49" stroke={hair} strokeWidth="4" strokeLinecap="round" fill="none" />}
    </g>
  );
}

function SchoolBus({ x, y }: { x: number; y: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <ellipse cx="100" cy="2" rx="112" ry="6" fill="#1d3b2a" opacity=".25" />
      <path d="M8-84Q8-94 18-94H168Q180-94 184-82L194-48Q200-46 200-38V-12H8Z" fill="#f4b223" />
      <path d="M8-28H200V-12H8Z" fill="#cf8d12" />
      <path d="M8-42H197" stroke="#2b2b2b" strokeWidth="4" />
      {[20, 50, 80, 110].map((wx) => (
        <g key={wx}>
          <rect x={wx} y="-80" width="24" height="24" rx="3" fill="#cfe8f2" />
          <path d={`M${wx + 24}-80V-56H${wx + 9}Z`} fill="#a9cfe0" />
        </g>
      ))}
      <path d="M142-80H168Q173-80 175-74L181-54H142Z" fill="#cfe8f2" />
      <rect x="194" y="-34" width="7" height="9" rx="2" fill="#fff3c4" />
      {[48, 158].map((cx) => (
        <g key={cx}>
          <circle cx={cx} cy="-11" r="15" fill="#2b2b2b" />
          <circle cx={cx} cy="-11" r="6.5" fill="#c9ccd1" />
        </g>
      ))}
    </g>
  );
}

const Window = ({ x, y }: { x: number; y: number }) => (
  <g>
    <rect x={x - 4} y={y - 4} width="46" height="50" fill="#fff8e8" />
    <rect x={x} y={y} width="38" height="42" fill={GLASS} />
    <path d={`M${x} ${y}h38L${x} ${y + 30}Z`} fill="#6f9db8" />
    <path d={`M${x + 19} ${y}v42M${x} ${y + 21}h38`} stroke="#fff8e8" strokeWidth="3" />
    <rect x={x - 7} y={y + 46} width="52" height="5" fill={WALL_DARK} />
  </g>
);

const Arch = ({ x }: { x: number }) => (
  <g>
    <path d={`M${x} 372v-56a27 27 0 0 1 54 0v56Z`} fill="#6d4a3a" />
    <path d={`M${x + 14} 372v-54a27 27 0 0 1 40-22a27 27 0 0 0-27-7a27 27 0 0 0-27 27v56Z`} fill="#573a2e" />
  </g>
);

/** The name as painted on the board, on one or two lines; a name too long to read there leaves the board plain. */
export function boardLines(name: string): string[] {
  const words = name.trim().split(/\s+/);
  if (name.length <= 20) return [words.join(" ")];
  if (name.length > 46) return [];
  let best: string[] = [];
  for (let i = 1; i < words.length; i++) {
    const pair = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    if (!best.length || Math.max(...pair.map((l) => l.length)) < Math.max(...best.map((l) => l.length))) best = pair;
  }
  return best;
}

export function SchoolScene({ schoolName, className }: { schoolName: string; className?: string }) {
  const lines = boardLines(schoolName);
  const size = lines.length ? Math.min(lines.length === 1 ? 30 : 22, 400 / Math.max(...lines.map((l) => l.length))) : 0;
  return (
    <svg viewBox="0 0 1440 460" preserveAspectRatio="xMidYMax slice" aria-hidden="true" className={className}>
      <circle cx="250" cy="96" r="42" fill="#ffd76a" />
      <g fill="#fff">
        <path d="M356 92c4-18 28-22 38-8 10-16 40-12 42 8 16-2 24 18 8 24H352c-16-4-12-24 4-24Z" />
        <path d="M1086 62c4-16 24-20 34-8 12-16 40-10 40 10 16 0 20 18 6 22h-84c-14-4-12-24 4-24Z" opacity=".9" />
      </g>
      <path d="M0 330C160 270 300 290 460 318S800 260 980 300s320-20 460-6V460H0Z" fill="#bfe0c4" />
      {[60, 330, 1130, 1400].map((x, i) => (
        <Tree key={x} x={x} y={356} s={i % 2 ? 0.8 : 0.95} far />
      ))}
      <path d="M0 366C240 346 480 352 720 352s480-8 720 12V460H0Z" fill="#7dbb6a" />

      {/* Building: two wings and a taller middle with the name board. */}
      <g>
        <rect x="420" y="206" width="600" height="168" fill={WALL} />
        <rect x="838" y="206" width="182" height="168" fill="#f5deb4" />
        <path d="M408 192H1032V210H408Z" fill={BRICK} />
        <path d="M838 192H1032V210H838Z" fill={BRICK_DARK} />
        <rect x="420" y="278" width="600" height="8" fill={BRICK} />
        {[444, 508, 572, 830, 894, 958].map((x) => (
          <Window key={x} x={x} y={222} />
        ))}
        {[434, 500, 566, 820, 886, 952].map((x) => (
          <Arch key={x} x={x} />
        ))}
        <path d="M622 140H818V374H622Z" fill="#fff2d8" />
        <path d="M790 140H818V374H790Z" fill={WALL_DARK} />
        <path d="M604 142 720 78 836 142Z" fill={BRICK} />
        <path d="M720 78 836 142H760Z" fill={BRICK_DARK} />
        <circle cx="720" cy="119" r="13" fill="#fff8e8" />
        <path d="M720 111V119L726 123" stroke="#3a2b25" strokeWidth="2.5" fill="none" strokeLinecap="round" />
        {[650, 701, 752].map((x) => (
          <Window key={x} x={x} y={228} />
        ))}
        <rect x="594" y="156" width="252" height="58" rx="3" fill="#14375e" />
        <rect x="599" y="161" width="242" height="48" rx="2" fill="none" stroke="#f4b223" strokeWidth="2" />
        {lines.map((l, i) => (
          <text key={l} x="720" y={lines.length === 1 ? 185 : 175 + i * 21} textAnchor="middle" dominantBaseline="central" fontSize={size} fontWeight="700" fill="#fff" className="font-display">
            {l}
          </text>
        ))}
        <path d="M676 374V324a44 40 0 0 1 88 0V374Z" fill="#5b3b2e" />
        <path d="M684 374V326a36 32 0 0 1 35-32V374ZM721 374V294a36 32 0 0 1 35 32V374Z" fill="#8a5a3c" />
        <path d="M660 374H780L792 386H648Z" fill="#e8d6b4" />
        <path d="M648 386H792L804 398H636Z" fill="#d3bd95" />
      </g>

      <path d="M636 398H804C830 420 880 440 930 460H510C560 440 610 420 636 398Z" fill="#efd9ae" />
      <g transform="translate(-52 0)">
        <path d="M560 398V150" stroke="#e9edf0" strokeWidth="5" />
        <circle cx="560" cy="147" r="5" fill="#f4b223" />
        <path d="M563 154C580 148 592 162 612 154L604 170 612 184C592 192 580 178 563 184Z" fill="#e2572b" />
      </g>

      <Tree x={352} y={402} s={1.35} />
      <Tree x={1088} y={398} s={1.15} />
      <Tree x={150} y={410} s={1.1} />
      <Tree x={1352} y={404} s={1.4} />
      <SchoolBus x={1126} y={428} />
      <path d="M0 424C60 414 170 416 300 432S420 460 420 460H0Z" fill="#5da556" />
      <Child x={606} y={436} top="#fff" bag="#d2452f" skirt />
      <Child x={650} y={440} s={1.06} top="#fff" bag="#2f7fb5" />
      <Child x={820} y={432} s={0.94} top="#fff" bag="#f4b223" skirt flip />
      <Child x={470} y={428} s={0.9} top="#fff" bag="#2f8f5b" />
    </svg>
  );
}
