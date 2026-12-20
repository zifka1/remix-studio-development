import { useState, useRef, CSSProperties, ReactNode } from "react";
import { clamp, num } from "@/audio/model";
export function Icon({
  title,
  children,
  onClick,
  disabled,
  active,
}: {
  title: string;
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  active?: boolean;
}) {
  return (
    <button
      className={"icon " + (active ? "active" : "")}
      title={title}
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}
export function Numeric({
  value,
  min,
  max,
  step,
  label,
  change,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  label: string;
  change: (v: number) => void;
}) {
  const [text, set] = useState<string | null>(null);
  return (
    <input
      className="numeric"
      aria-label={label}
      type="number"
      min={min}
      max={max}
      step={step}
      value={text ?? num(value, 3)}
      onFocus={(e) => e.target.select()}
      onChange={(e) => {
        set(e.target.value);
        const n = e.target.valueAsNumber;
        if (Number.isFinite(n) && n >= min && n <= max) change(n);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      onBlur={() => set(null)}
    />
  );
}
export function Dial({
  label,
  value,
  range,
  change,
  disabled = false,
  log = false,
}: {
  label: string;
  value: number;
  range: [number, number, number, string?, number?];
  change: (v: number) => void;
  disabled?: boolean;
  log?: boolean;
}) {
  const [def, min, max, unit = "", step = 1] = range,
    ratio = log
      ? Math.log(value / min) / Math.log(max / min)
      : (value - min) / (max - min);
  const drag = useRef([0, 0]);
  const [edit, set] = useState(false);
  const update = (x: number) =>
    change(clamp(num(Math.round(x / step) * step, 4), min, max));
  return (
    <div className="dial">
      <div
        className="knob"
        aria-disabled={disabled}
        role="slider"
        aria-label={label}
        aria-valuenow={value}
        aria-valuemin={min}
        aria-valuemax={max}
        tabIndex={disabled ? -1 : 0}
        style={{ "--arc": ratio * 270 + "deg" } as CSSProperties}
        title={
          label +
          " • Drag vertically, Shift for fine control, right-click to reset"
        }
        onContextMenu={(e) => {
          e.preventDefault();
          if (!disabled) change(def);
        }}
        onDoubleClick={() => !disabled && change(def)}
        onKeyDown={(e) => {
          if (["ArrowUp", "ArrowDown"].includes(e.key)) {
            e.preventDefault();
            update(value + (e.key === "ArrowUp" ? step : -step));
          }
        }}
        onPointerDown={(e) => {
          e.stopPropagation();
          if (disabled || e.button !== 0) return;
          drag.current = [e.clientY, ratio];
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const r = clamp(
            drag.current[1] +
              (drag.current[0] - e.clientY) / (e.shiftKey ? 900 : 140),
            0,
            1,
          );
          update(log ? min * (max / min) ** r : min + r * (max - min));
        }}
      >
        <i />
      </div>
      <span>{label}</span>
      {edit ? (
        <div onBlur={() => set(false)}>
          <Numeric
            label={label}
            value={value}
            min={min}
            max={max}
            step={step}
            change={change}
          />
        </div>
      ) : (
        <button
          disabled={disabled}
          title="Enter value"
          onClick={() => set(true)}
        >
          {value.toFixed(unit === "×" ? 2 : step < 1 ? 1 : 0)}
          {unit === "×" ? "×" : unit === "%" ? "%" : " " + unit}
        </button>
      )}
    </div>
  );
}
