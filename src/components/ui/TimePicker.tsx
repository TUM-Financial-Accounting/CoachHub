import { useState, useRef, useEffect, useLayoutEffect, useId } from 'react';
import { Clock, Check } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { TimePickerProps } from "../../types/ui";
import { parseFlexibleTime } from "../../lib/dateParse";
import { RequiredMark } from './RequiredMark';

const HOURS = Array.from({ length: 24 }, (_, i) => i);
// 5-minute steps for fast picking. The input still accepts any minute
// (the wheel just scrolls to the nearest 5-min for visual context).
const MINUTES = Array.from({ length: 12 }, (_, i) => i * 5);



interface WheelProps {
  items: number[];
  selectedValue: number;
  onSelect: (val: number) => void;
  label: string;
}


// --- RE-IMPLEMENTING THE CLEAN VERSION (VERSION 2) WITH PERFORMANCE FIXES ---

function Wheel({ items, selectedValue, onSelect, label }: WheelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const isInternalScroll = useRef(false);
  // True while we are about to set scrollTop programmatically. The browser
  // will fire a scroll event in response — we use this flag so the scroll
  // handler ignores that event and doesn't call onSelect.
  const programmaticScroll = useRef(false);

  // Use more sets to ensure even hard flicks don't hit physical boundaries
  const REPS = 20;
  const displayItems = Array(REPS).fill(items).flat();
  const ITEM_HEIGHT = 40;
  const SET_HEIGHT = items.length * ITEM_HEIGHT;
  const MIDDLE_SET = Math.floor(REPS / 2);

  // Center scroll on mount or external change
  useEffect(() => {
    if (scrollRef.current && !isInternalScroll.current) {
      let indexInSet = items.indexOf(selectedValue);
      if (indexInSet === -1) {
        // Selected value isn't one of our discrete options (e.g. user typed
        // a precise minute like 12 and the wheel only offers 5-minute steps).
        // Show the nearest option for visual context, but the programmatic
        // scroll guard below stops handleScroll from rewriting the user's
        // precise value back to that nearest option.
        const nearest = items.reduce((best, item) =>
          Math.abs(item - selectedValue) < Math.abs(best - selectedValue) ? item : best
        );
        indexInSet = items.indexOf(nearest);
      }
      const targetScroll = (MIDDLE_SET * SET_HEIGHT) + (indexInSet * ITEM_HEIGHT);
      programmaticScroll.current = true;
      scrollRef.current.scrollTop = targetScroll;
    }
    isInternalScroll.current = false;
  }, [items, selectedValue, SET_HEIGHT, MIDDLE_SET]);

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const target = e.currentTarget;

    // Ignore the scroll event we just triggered ourselves by setting
    // scrollTop. Without this guard a programmatic re-center would land on
    // the closest discrete item and then call onSelect, silently rewriting
    // a precise value (e.g. typing "13:12" would snap to "13:55").
    if (programmaticScroll.current) {
      programmaticScroll.current = false;
      return;
    }

    // DEBOUNCED SELECTION & SEAMLESS RE-CENTERING
    // We avoid jumping during active scrolling to preserve inertia.
    const timeoutId = (target as any)._timeout;
    if (timeoutId) clearTimeout(timeoutId);

    (target as any)._timeout = setTimeout(() => {
      const finalScrollTop = target.scrollTop;
      const index = Math.round(finalScrollTop / ITEM_HEIGHT);
      const actualValue = displayItems[index];

      // Re-center to middle set if we strayed too far.
      // Since the user stopped scrolling, this jump is invisible and preserves "infinity".
      const currentSet = Math.floor(index / items.length);
      if (currentSet !== MIDDLE_SET && index >= 0 && index < displayItems.length) {
          const indexInSet = index % items.length;
          const newScrollTop = (MIDDLE_SET * SET_HEIGHT) + (indexInSet * ITEM_HEIGHT);
          isInternalScroll.current = true;
          programmaticScroll.current = true;
          target.scrollTop = newScrollTop;
      }

      if (actualValue !== undefined && actualValue !== selectedValue) {
        isInternalScroll.current = true;
        onSelect(actualValue);
      }
    }, 150);
  };

  return (
    <div className="flex flex-col items-center flex-1">
      <span className="text-[10px] font-bold text-muted uppercase tracking-widest mb-3">{label}</span>
      <div className="relative w-full h-[200px] overflow-hidden rounded-xl bg-black/20">
        {/* Selection Glass */}
        <div className="absolute top-1/2 left-0 w-full h-10 -translate-y-1/2 bg-blue-500/10 border-y border-blue-500/20 pointer-events-none z-10" />
        
        {/* Gradients */}
        <div className="absolute top-0 left-0 w-full h-20 bg-gradient-to-b from-background via-background to-transparent pointer-events-none z-20" />
        <div className="absolute bottom-0 left-0 w-full h-20 bg-gradient-to-t from-background via-background to-transparent pointer-events-none z-20" />

        <div 
          ref={scrollRef}
          onScroll={handleScroll}
          className="h-full overflow-y-auto snap-y snap-mandatory no-scrollbar overscroll-none"
          style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
        >
          {/* 80px padding at top/bottom centers the items in the 200px container */}
          <div className="flex flex-col py-[80px]">
            {displayItems.map((item, idx) => (
              <div
                key={idx}
                className="h-10 flex-shrink-0 flex items-center justify-center snap-center cursor-pointer select-none group"
                onClick={() => {
                   // No isInternalScroll here: unlike a scroll, a click must re-center the wheel.
                   onSelect(item);
                }}
              >
                <span className={`font-mono text-lg font-bold transition-all duration-200 ${
                  item === selectedValue
                    ? 'text-blue-400 scale-110'
                    : 'text-dimmed group-hover:text-muted'
                }`}>
                  {String(item).padStart(2, '0')}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function TimePicker({ value, onChange, label, required }: TimePickerProps) {
  const { t } = useTranslation();
  const inputId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [draft, setDraft] = useState<string>(value || '');
  const [draftInvalid, setDraftInvalid] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // True only while the user is actively typing in the text field. The wheel
  // updates `value` while the input is still focused, so a focus check alone
  // would leave the visible text stale — the field would keep showing the old
  // time even though the wheel moved. Tracking typing explicitly lets the
  // field follow the wheel.
  const typingRef = useRef(false);

  const parts = value ? value.split(':') : ['09', '00'];
  const h24 = parseInt(parts[0], 10);
  const minute = parseInt(parts[1], 10);

  // Keep the input text synced with the value unless the user is mid-typing.
  useEffect(() => {
    if (!typingRef.current) {
      setDraft(value || '');
      setDraftInvalid(false);
    }
  }, [value]);

  const commitDraft = () => {
    typingRef.current = false;
    const trimmed = draft.trim();
    if (!trimmed) {
      setDraftInvalid(false);
      if (value) onChange('');
      return;
    }
    const parsed = parseFlexibleTime(trimmed);
    if (parsed) {
      setDraftInvalid(false);
      setDraft(parsed);
      if (parsed !== value) onChange(parsed);
    } else {
      setDraftInvalid(true);
      setDraft(value || '');
    }
  };

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Position the popup with fixed, viewport-clamped coordinates so it never
  // gets clipped by a modal's overflow or run off the screen edge. Layout
  // effect so it's placed before paint (no first-frame flash at 0,0).
  useLayoutEffect(() => {
    if (!isOpen) return;
    const el = containerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const PW = 288, PH = 330;
    setCoords({
      top: Math.max(8, Math.min(r.bottom + 8, window.innerHeight - PH - 8)),
      left: Math.max(8, Math.min(r.left, window.innerWidth - PW - 8)),
    });
  }, [isOpen]);

  const setHour = (h: number) => {
    onChange(`${String(h).padStart(2, '0')}:${String(minute).padStart(2, '0')}`);
  };

  const setMinute = (m: number) => {
    onChange(`${String(h24).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
  };

  return (
    <div className="relative space-y-2" ref={containerRef}>
      {label && (
        <label htmlFor={inputId} className="text-[11px] font-bold text-muted uppercase tracking-widest ml-1">
          {label}{required && <RequiredMark />}
        </label>
      )}

      <div
        className={`w-full bg-surface border text-sm rounded-xl flex items-center transition-all
          ${draftInvalid
            ? 'border-rose-500/60 ring-4 ring-rose-500/20'
            : isOpen
            ? 'border-blue-500/50 ring-4 ring-ring'
            : 'border-border-subtle hover:border-border'
          }`}
      >
        <input
          id={inputId}
          required={required}
          ref={inputRef}
          type="text"
          inputMode="numeric"
          placeholder={t('common.timePlaceholder')}
          value={draft}
          onChange={e => {
            typingRef.current = true;
            setDraft(e.target.value);
            if (draftInvalid) setDraftInvalid(false);
          }}
          onFocus={() => setIsOpen(true)}
          onBlur={commitDraft}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitDraft();
              inputRef.current?.blur();
            } else if (e.key === 'Escape') {
              typingRef.current = false;
              setDraft(value || '');
              setDraftInvalid(false);
              inputRef.current?.blur();
            }
          }}
          className="flex-1 bg-transparent px-4 py-3.5 outline-none rounded-l-xl font-mono placeholder:text-dimmed text-foreground"
        />
        <button
          type="button"
          aria-label={t('common.openTimePicker')}
          onClick={() => setIsOpen(o => !o)}
          className="px-3 py-3.5 text-muted hover:text-blue-400 transition-colors rounded-r-xl"
        >
          <Clock size={16} className={isOpen ? 'text-blue-400' : ''} />
        </button>
      </div>

      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, y: -10, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.95 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
            style={{ position: 'fixed', top: coords?.top ?? 0, left: coords?.left ?? 0, width: 288, zIndex: 9999 }}
            className="bg-background backdrop-blur-xl border border-border rounded-2xl shadow-2xl p-6 overflow-hidden"
          >
            <div className="flex gap-4 items-center mb-6">
              <Wheel items={HOURS} selectedValue={h24} onSelect={setHour} label={t('common.hour')} />
              <div className="text-2xl font-bold text-dimmed mt-6">:</div>
              <Wheel items={MINUTES} selectedValue={minute} onSelect={setMinute} label={t('common.minute')} />
            </div>

            <Button 
              variant="primary" 
              className="w-full py-3 rounded-xl text-xs font-bold"
              onClick={() => setIsOpen(false)}
              icon={<Check size={14} />}
            >
              Done
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function Button({ variant = 'primary', className = '', onClick, children, icon }: any) {
    const variants = {
        primary: 'bg-blue-600 hover:bg-blue-500 text-white shadow-lg shadow-blue-500/20',
        secondary: 'bg-surface-raised hover:bg-surface-hover text-foreground border border-border-subtle',
        danger: 'bg-rose-600 hover:bg-rose-500 text-white',
        ghost: 'bg-transparent hover:bg-surface-hover text-muted hover:text-foreground'
    };

    return (
        <button
            onClick={onClick}
            className={`flex items-center justify-center gap-2 transition-all active:scale-[0.98] ${variants[variant as keyof typeof variants]} ${className}`}
        >
            {icon}
            {children}
        </button>
    );
}
