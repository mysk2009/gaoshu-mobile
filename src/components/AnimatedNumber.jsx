import React, { useEffect, useRef, useState } from "react";

export default function AnimatedNumber({ value, className = "" }) {
  const text = String(value ?? "");
  const previousRef = useRef(text);
  const [transition, setTransition] = useState({
    previous: text,
    current: text,
    version: 0,
    animate: false,
  });

  useEffect(() => {
    if (previousRef.current === text) return;
    const previous = previousRef.current;
    previousRef.current = text;
    setTransition((state) => ({
      previous,
      current: text,
      version: state.version + 1,
      animate: true,
    }));
  }, [text]);

  return (
    <span
      className={`animated-number${transition.animate ? " is-changing" : ""}${className ? ` ${className}` : ""}`}
      aria-label={text}
    >
      <span className="animated-number-viewport" aria-hidden="true">
        <span
          className="animated-number-value is-current"
          key={`current-${transition.version}`}
        >
          {transition.current}
        </span>
        {transition.animate && (
          <span
            className="animated-number-value is-previous"
            key={`previous-${transition.version}`}
          >
            {transition.previous}
          </span>
        )}
      </span>
    </span>
  );
}
