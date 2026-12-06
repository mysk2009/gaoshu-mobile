import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  getConfig,
  listBackgrounds,
  revokeBackgroundUrls,
  subscribeCustomBackgrounds,
} from "../lib/customBackgrounds";
import "../styles/backgrounds.css";

function BackgroundView({ settings }) {
  const images = settings.images;
  const enabled = Boolean(settings.enabled && images.length);
  const activeIndex = Math.max(
    0,
    images.findIndex((image) => image.id === settings.activeId),
  );
  const signature = images.map((image) => `${image.id}:${image.url}`).join("|");
  const [frame, setFrame] = useState(() => ({
    active: 0,
    index: activeIndex,
    slots: [images[activeIndex] || null, images[activeIndex] || null],
  }));

  useEffect(() => {
    setFrame({
      active: 0,
      index: activeIndex,
      slots: [images[activeIndex] || null, images[activeIndex] || null],
    });
  }, [signature, activeIndex]);

  useEffect(() => {
    if (!enabled || images.length < 2) return undefined;
    const delay = Math.max(1, Number(settings.intervalMinutes) || 10) * 60 * 1000;
    const timer = window.setInterval(() => {
      setFrame((current) => {
        const active = current.active === 0 ? 1 : 0;
        const index = (current.index + 1) % images.length;
        const slots = current.slots.slice();
        slots[active] = images[index];
        return { active, index, slots };
      });
    }, delay);
    return () => window.clearInterval(timer);
  }, [enabled, signature, settings.intervalMinutes]);

  if (!enabled) return null;
  return (
    <div className="custom-background-layer" aria-hidden="true" data-custom-background>
      {frame.slots.map((image, slot) => (
        <div
          key={slot}
          className={`custom-background-image${frame.active === slot ? " is-active" : ""}`}
          data-background-id={image?.id || ""}
          style={image ? { backgroundImage: `url("${image.url}")` } : undefined}
        />
      ))}
      <div className="custom-background-scrim" />
    </div>
  );
}

export default function CustomBackgroundLayer() {
  const [settings, setSettings] = useState({
    enabled: false,
    intervalMinutes: 10,
    activeId: "",
    images: [],
  });
  const imagesRef = useRef([]);
  const loadSequence = useRef(0);

  useEffect(() => {
    let alive = true;

    const refresh = async () => {
      const loadId = ++loadSequence.current;
      try {
        const [images, config] = await Promise.all([listBackgrounds(), getConfig()]);
        if (!alive || loadId !== loadSequence.current) {
          revokeBackgroundUrls(images);
          return;
        }
        const previousImages = imagesRef.current;
        imagesRef.current = images;
        setSettings({ ...config, images });
        revokeBackgroundUrls(previousImages);
      } catch {
        if (alive && loadId === loadSequence.current) {
          const previousImages = imagesRef.current;
          imagesRef.current = [];
          setSettings((current) => ({ ...current, images: [] }));
          revokeBackgroundUrls(previousImages);
        }
      }
    };

    const unsubscribe = subscribeCustomBackgrounds(refresh);
    refresh();
    return () => {
      alive = false;
      loadSequence.current += 1;
      unsubscribe();
      revokeBackgroundUrls(imagesRef.current);
      imagesRef.current = [];
    };
  }, []);

  const enabled = Boolean(settings.enabled && settings.images.length);
  useEffect(() => {
    document.body.classList.toggle("has-custom-background", enabled);
    return () => document.body.classList.remove("has-custom-background");
  }, [enabled]);

  return createPortal(<BackgroundView settings={settings} />, document.body);
}
