import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AnchorHTMLAttributes, KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";
import "./appSwitcher.css";

/**
 * The app switcher at the left of every Amashuri app's top bar: one button with
 * the current app, the logos of the others, and a card that lists them all.
 *
 * IDENTICAL COPY in all four web apps (Amashuri, Task Mentor, Tendo, Tupo):
 * change this file and appSwitcher.css together, in every repo. Each app passes
 * its own list and link props (how an app is opened stays in that app's
 * launch helper), so nothing here knows about routing or sign-in.
 *
 * The card is portalled to <body>: the top bars use backdrop-filter, which would
 * otherwise trap the phone sheet inside the 64px bar.
 */

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { "aria-busy"?: boolean };

export interface SwitcherApp {
  id: string;
  name: string;
  description?: string | null;
  iconUrl?: string | null;
  /** SSO client id: picks the built-in logo and wording for our own apps. */
  clientId?: string | null;
  /** What waits there, e.g. { count: 3, label: "3 to do" }; only pass real numbers. */
  waiting?: { count: number; label: string } | null;
  link: LinkProps;
}

export interface AppSwitcherProps {
  /** Client id of the app you are in (see KNOWN below). */
  current: KnownId;
  apps: SwitcherApp[];
  loading?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Go to this app's own home page. */
  onHome: () => void;
  /** Link to the page where the apps can be installed. */
  installLink?: LinkProps;
  /** Keep the name on phones too (only for bars with room). */
  nameOnPhone?: boolean;
}

export type KnownId = "mis" | "taskmentor_app" | "discipline_attendance" | "tupo";

const AmashuriMark = () => {
  const id = useId().replace(/:/g, "");
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#5b8cff" />
          <stop offset="0.55" stopColor="#2f56d9" />
          <stop offset="1" stopColor="#1a2b8c" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill={`url(#${id})`} />
      <path d="M13 29 L32 13 L51 29" fill="none" stroke="#fff" strokeWidth="5.5" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="20" y="31" width="10" height="10" rx="3" fill="#fff" />
      <rect x="34" y="31" width="10" height="10" rx="3" fill="#fbbf24" />
      <rect x="34" y="44" width="10" height="10" rx="3" fill="#fff" fillOpacity="0.6" />
      <rect x="20" y="44" width="10" height="10" rx="3" fill="#fff" />
    </svg>
  );
};

const TaskMentorMark = () => (
  <svg viewBox="0 0 64 64" aria-hidden="true">
    <rect width="64" height="64" rx="16" fill="#1d4ed8" />
    <rect x="8" y="8" width="48" height="48" rx="11" fill="#3b82f6" />
    <path transform="translate(12 12) scale(1.667)" fill="#fff" d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" />
  </svg>
);

const TupoMark = () => (
  <svg viewBox="8 4 112 122" aria-hidden="true">
    <path
      fill="#005EF9"
      fillRule="evenodd"
      d="M64 10a48 48 0 1 1 0 96 48 48 0 0 1-15.5-2.6l-26.8 17.4 8.9-25.6A48 48 0 0 1 64 10zm-28 34a6.5 6.5 0 0 0 0 13h56a6.5 6.5 0 0 0 0-13zm0 22a6.5 6.5 0 0 0 0 13h34a6.5 6.5 0 0 0 0-13z"
    />
  </svg>
);

/** Tendo's mark is an image it serves itself; the viewBox trims its empty margin and a stray dash in the file. */
const TendoMark = () => (
  <svg viewBox="31 35 306 306" aria-hidden="true">
    <image href="https://tendo.amashuri.com/icon.png" width="374" height="374" />
  </svg>
);

/** Our own apps, in the order people meet them. `plate`: a bare mark that needs a tile behind it. */
const KNOWN: Record<KnownId, { name: string; description: string; about: string; mark: () => ReactNode; plate?: boolean }> = {
  mis: { name: "Amashuri", description: "Timetable, lessons and reports", about: "Your school's main app: timetable, lessons, school records and reports.", mark: () => <AmashuriMark /> },
  taskmentor_app: { name: "TaskMentor", description: "Quizzes, assignments and marks", about: "Take or set quizzes, hand in and grade assignments, and follow marks.", mark: () => <TaskMentorMark /> },
  discipline_attendance: { name: "Tendo", description: "Attendance and discipline", about: "Class registers, attendance and student discipline in one place.", mark: () => <TendoMark />, plate: true },
  tupo: { name: "Tupo", description: "Chat, meetings, mail and feed", about: "Chat with your school, join meetings, send mail and read the feed.", mark: () => <TupoMark />, plate: true },
};
const ORDER = Object.keys(KNOWN);

const known = (id?: string | null) => (id && Object.prototype.hasOwnProperty.call(KNOWN, id) ? KNOWN[id as KnownId] : undefined);

/** The list as shown: no current app, our own apps first, then the rest as the feed orders them. */
const arrangeApps = (apps: SwitcherApp[], current: string): SwitcherApp[] => {
  const rank = (a: SwitcherApp) => {
    const i = ORDER.indexOf(a.clientId ?? "");
    return i < 0 ? ORDER.length : i;
  };
  return apps.filter((a) => a.clientId !== current).sort((a, b) => rank(a) - rank(b));
};

const describe = (a: SwitcherApp) => {
  const text = known(a.clientId)?.description ?? a.description?.trim() ?? "";
  return text.toLowerCase() === a.name.trim().toLowerCase() ? "" : text;
};

/** The popup always says something: our own wording, else what the school's administrator wrote, else a plain line. */
const explain = (a: SwitcherApp) => known(a.clientId)?.about ?? (describe(a) || `Another app your school uses. Opens ${a.name}.`);

/**
 * The app's logo on a tile of one shape, so logos of every kind line up; the
 * first letter when the image is missing or doesn't load.
 */
const AppLogo = ({ name, clientId, iconUrl }: { name: string; clientId?: string | null; iconUrl?: string | null }) => {
  const k = known(clientId);
  const [failed, setFailed] = useState<string | null>(null);
  if (k) return <span className={`nga-sw-logo${k.plate ? " nga-sw-plate" : ""}`}>{k.mark()}</span>;
  if (iconUrl && failed !== iconUrl) {
    return (
      <span className="nga-sw-logo nga-sw-plate">
        <img src={iconUrl} alt="" draggable={false} onError={() => setFailed(iconUrl)} />
      </span>
    );
  }
  return (
    <span className="nga-sw-logo nga-sw-letter" aria-hidden="true">
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
};

const Icon = ({ d, size = 16 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const CHEVRON = "m6 9 6 6 6-6";
const CLOSE = "M18 6 6 18M6 6l12 12";
const SEARCH = "m21 21-4.3-4.3M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z";
const GET = "M12 4v11m0 0 4.5-4.5M12 15l-4.5-4.5M5 20h14";

/** Search is worth its space only once the grid no longer reads at a glance (more than three rows). */
const SEARCH_FROM = 9;
const PEEK = 3;
const CARD_W = 328;
const COLS = 3;
const PHONE_COLS = 4;
const PHONE = "(max-width: 639px)";
const isPhone = () => typeof window !== "undefined" && !!window.matchMedia?.(PHONE).matches;

/**
 * First-time hint. One cookie for every *.amashuri.com app, so a person is shown
 * around once and not again in each app: "open" once they have opened the card,
 * else how many times the hint was shown (it gives up after three).
 */
const HINT_COOKIE = "nga_sw";
const HINT_MAX = 3;
const readHint = () => (typeof document === "undefined" ? "open" : (document.cookie.match(/(?:^|; )nga_sw=([^;]*)/)?.[1] ?? "0"));
const writeHint = (value: string) => {
  const shared = /(^|\.)amashuri\.com$/.test(window.location.hostname) ? "; domain=.amashuri.com; secure" : "";
  document.cookie = `${HINT_COOKIE}=${value}; path=/; max-age=31536000; samesite=lax${shared}`;
};
const isNewHere = () => {
  const v = readHint();
  return v !== "open" && Number(v) < HINT_MAX;
};

interface CardProps extends Pick<AppSwitcherProps, "current" | "loading" | "onHome" | "installLink"> {
  list: SwitcherApp[];
  anchor: RefObject<HTMLButtonElement | null>;
  close: (refocus?: boolean) => void;
}

interface Tip {
  id: string;
  name: string;
  text: string;
  note?: string;
  clientId?: string | null;
  iconUrl?: string | null;
  top: number;
  left: number;
}
/** A pause before the first popup, so crossing the card doesn't flash one; then it follows at once. */
const TIP_WAIT = 180;
const TIP_LINGER = 120;

/** The card itself; mounted only while open, so search and focus start fresh each time. */
const AppsCard = ({ current, list, loading, onHome, installLink, anchor, close }: CardProps) => {
  const here = KNOWN[current];
  const [query, setQuery] = useState("");
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const tipId = useId();

  // What an app is for, beside the card and level with the app, so it never covers another one.
  const [tip, setTip] = useState<Tip | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const hideTip = (wait = 0) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setTip(null), wait);
  };
  const showTip = (tile: HTMLElement, what: Omit<Tip, "top" | "left">, wait: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const c = card.current?.getBoundingClientRect();
      if (!c) return;
      const r = tile.getBoundingClientRect();
      setTip({ ...what, top: r.top + r.height / 2, left: c.right + 12 });
    }, wait);
  };
  const tipFor = (target: EventTarget, wait: number) => {
    const tile = (target as HTMLElement).closest<HTMLElement>("[data-app]");
    if (!tile) return hideTip(TIP_LINGER);
    const id = tile.dataset.app!;
    if (id === current) return showTip(tile, { id, name: here.name, text: here.about, note: "You are here", clientId: current }, wait);
    const a = list.find((x) => x.id === id);
    if (a) showTip(tile, { id, name: a.name, text: explain(a), note: a.waiting?.count ? a.waiting.label : undefined, clientId: a.clientId, iconUrl: a.iconUrl }, wait);
  };
  const describedBy = (id: string) => (tip?.id === id ? tipId : undefined);

  const q = query.trim().toLowerCase();
  const shown = q ? list.filter((a) => `${a.name} ${describe(a)}`.toLowerCase().includes(q)) : list;
  const searchable = list.length >= SEARCH_FROM;

  // Under the button, kept on screen; on phones the CSS turns the card into a sheet.
  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      setPos({ top: r.bottom + 8, left: Math.max(12, Math.min(r.left, window.innerWidth - CARD_W - 12)) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor]);

  useEffect(() => {
    // No keyboard popping up over the sheet on a phone.
    const field = isPhone() ? null : card.current?.querySelector<HTMLElement>("input");
    (field ?? card.current)?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [close]);

  const onCardKeys = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const root = card.current;
    if (!root) return;
    if (e.key === "Tab") {
      const stops = Array.from(root.querySelectorAll<HTMLElement>("a[href],button,input")).filter((el) => el.offsetParent !== null);
      const first = stops[0];
      const last = stops[stops.length - 1];
      const at = document.activeElement;
      if (e.shiftKey && (at === first || at === root)) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first?.focus();
      }
      return;
    }
    const inField = (e.target as HTMLElement).tagName === "INPUT";
    const tiles = Array.from(root.querySelectorAll<HTMLElement>("[data-app]"));
    if (!tiles.length) return;
    const at = tiles.indexOf(document.activeElement as HTMLElement);
    if (inField && e.key === "Enter" && q) {
      e.preventDefault();
      tiles[0]?.click();
      return;
    }
    const cols = isPhone() ? PHONE_COLS : COLS;
    const step = ({ ArrowDown: cols, ArrowUp: -cols, ArrowRight: inField ? 0 : 1, ArrowLeft: inField ? 0 : -1 } as Record<string, number>)[e.key];
    if (!step) return;
    e.preventDefault();
    const next = at < 0 ? 0 : at + step;
    if (next < 0) root.querySelector<HTMLElement>("input")?.focus();
    else tiles[Math.min(next, tiles.length - 1)]?.focus();
  };

  return createPortal(
    <div className="nga-sw-layer">
      <div className="nga-sw-veil" onMouseDown={() => close(false)} />
      <div
        ref={card}
        className="nga-sw-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onCardKeys}
        style={pos ? { top: pos.top, left: pos.left } : undefined}
      >
        <div className="nga-sw-head">
          <h2 id={titleId}>Apps</h2>
          {installLink && (
            <a
              {...installLink}
              className="nga-sw-get"
              onClick={(e) => {
                installLink.onClick?.(e);
                window.setTimeout(() => close(false), 0);
              }}
            >
              <Icon d={GET} size={14} />
              Install
            </a>
          )}
          <button type="button" className="nga-sw-x" aria-label="Close" onClick={() => close()}>
            <Icon d={CLOSE} size={18} />
          </button>
        </div>

        {searchable && (
          <label className="nga-sw-find">
            <Icon d={SEARCH} size={15} />
            <input type="text" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find an app" aria-label="Find an app" autoComplete="off" />
          </label>
        )}

        <div className="nga-sw-body" onScroll={() => tip && hideTip()}>
          <ul
            className="nga-sw-grid"
            onPointerOver={(e) => e.pointerType !== "touch" && tipFor(e.target, tip ? 0 : TIP_WAIT)}
            onPointerLeave={() => hideTip(TIP_LINGER)}
            onFocus={(e) => e.target.matches(":focus-visible") && tipFor(e.target, 0)}
            onBlur={() => hideTip()}
          >
            {!q && (
              <li>
                <button
                  type="button"
                  data-app={current}
                  aria-current="page"
                  className="nga-sw-app nga-sw-on"
                  aria-describedby={describedBy(current)}
                  onClick={() => {
                    close(false);
                    onHome();
                  }}
                >
                  <AppLogo name={here.name} clientId={current} />
                  <span className="nga-sw-label">{here.name}</span>
                </button>
              </li>
            )}
            {loading && !list.length
              ? Array.from({ length: 5 }, (_, i) => (
                  <li key={i} aria-hidden="true">
                    <span className="nga-sw-app">
                      <span className="nga-sw-logo nga-sw-bone" />
                      <span className="nga-sw-line nga-sw-bone" />
                    </span>
                  </li>
                ))
              : shown.map((a) => {
                  const waiting = a.waiting && a.waiting.count > 0 ? a.waiting : null;
                  return (
                    <li key={a.id}>
                      <a
                        {...a.link}
                        data-app={a.id}
                        className="nga-sw-app"
                        aria-describedby={describedBy(a.id)}
                        aria-label={waiting ? `${a.name}, ${waiting.label}` : a.name}
                      >
                        <span className="nga-sw-pin">
                          <AppLogo {...a} />
                          {waiting && <span className="nga-sw-count">{waiting.count > 99 ? "99+" : waiting.count}</span>}
                        </span>
                        <span className="nga-sw-label">{a.name}</span>
                      </a>
                    </li>
                  );
                })}
          </ul>
          {loading && !list.length && (
            <span className="nga-sw-sr" role="status">
              Loading your apps
            </span>
          )}
          {!loading && !shown.length && (
            <p className="nga-sw-none" role="status">
              {q ? `No app matches “${query.trim()}”.` : "No other apps are open to you yet. Your school's administrator can add them."}
            </p>
          )}
        </div>
      </div>
      {tip && (
        <div id={tipId} role="tooltip" className="nga-sw-tip" style={{ top: tip.top, left: tip.left }}>
          <div key={tip.id} className="nga-sw-tip-in">
            <AppLogo {...tip} />
            <div>
              <b>{tip.name}</b>
              <p>{tip.text}</p>
              {tip.note && <span className="nga-sw-note">{tip.note}</span>}
            </div>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
};

export const AppSwitcher = ({ current, apps, loading = false, open, onOpenChange, onHome, installLink, nameOnPhone = false }: AppSwitcherProps) => {
  const here = KNOWN[current];
  const list = useMemo(() => arrangeApps(apps, current), [apps, current]);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(
    (refocus = true) => {
      onOpenChange(false);
      if (refocus) button.current?.focus();
    },
    [onOpenChange],
  );

  // Someone who has never opened the card: the logos wave, then a short hint.
  const [fresh, setFresh] = useState(isNewHere);
  const [hint, setHint] = useState(false);
  const ready = fresh && list.length > 0;
  useEffect(() => {
    if (!ready) return;
    const show = window.setTimeout(() => {
      setHint(true);
      writeHint(String(Number(readHint()) + 1));
    }, 1800);
    const hide = window.setTimeout(() => setHint(false), 12_000);
    return () => {
      window.clearTimeout(show);
      window.clearTimeout(hide);
    };
  }, [ready]);
  const openCard = () => {
    writeHint("open");
    setFresh(false);
    setHint(false);
    onOpenChange(true);
  };

  const names = list.map((a) => a.name);
  const label = names.length ? `${here.name}. Switch app: ${names.join(", ")}` : `${here.name}. Switch app`;

  return (
    <div className={`nga-sw${nameOnPhone ? " nga-sw-roomy" : ""}${ready ? " nga-sw-new" : ""}`}>
      <button
        ref={button}
        type="button"
        className="nga-sw-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        title="Switch app"
        onClick={() => (open ? close(false) : openCard())}
      >
        <AppLogo name={here.name} clientId={current} />
        <span className="nga-sw-name">{here.name}</span>
        {(loading || list.length > 0) && (
          <span className="nga-sw-peek" aria-hidden="true">
            {loading && !list.length
              ? Array.from({ length: PEEK }, (_, i) => <i key={i} className="nga-sw-bone" />)
              : list.slice(0, PEEK).map((a) => (
                  <i key={a.id}>
                    <AppLogo {...a} />
                  </i>
                ))}
            {list.length > PEEK && <i className="nga-sw-more nga-sw-wide">+{list.length - PEEK}</i>}
            {list.length > PEEK - 1 && <i className="nga-sw-more nga-sw-narrow">+{list.length - PEEK + 1}</i>}
          </span>
        )}
        <span className="nga-sw-chev">
          <Icon d={CHEVRON} size={14} />
        </span>
      </button>

      {hint && !open && (
        <button type="button" className="nga-sw-hint" onClick={openCard}>
          <b>Psst, more apps in here</b>
          <span>{names.slice(0, 2).join(", ")}{names.length > 2 ? ` and ${names.length - 2} more` : ""}</span>
        </button>
      )}
      {open && <AppsCard current={current} list={list} loading={loading} onHome={onHome} installLink={installLink} anchor={button} close={close} />}
    </div>
  );
};

export default AppSwitcher;
