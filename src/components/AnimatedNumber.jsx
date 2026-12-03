import React from "react";

export default function AnimatedNumber({ value, className = "" }) {
  const text = String(value ?? "");
  return (
    <span className={`animated-number${className ? ` ${className}` : ""}`}>
      {text}
    </span>
  );
}
