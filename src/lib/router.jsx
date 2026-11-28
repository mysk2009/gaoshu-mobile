import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

const RouterContext = createContext(null);

const SITE_ORIGIN = "http://router.local";
let locationKey = 0;

function parseRoute(value) {
  const url = new URL(String(value || "/"), SITE_ORIGIN);
  return {
    pathname: normalizePathname(url.pathname),
    search: url.search,
    hash: url.hash,
  };
}

function hashRoute() {
  if (typeof window === "undefined") return null;
  const value = window.location.hash;
  if (!value.startsWith("#/")) return null;
  return parseRoute(value.slice(1));
}

function makeServerPathSafe() {
  if (typeof window === "undefined") return;
  const pathname = window.location.pathname || "/";
  if (pathname === "/" || pathname === "/index.html") return;
  const legacyRoute = `${pathname}${window.location.search || ""}`;
  window.history.replaceState(
    window.history.state,
    "",
    `/#${legacyRoute}`,
  );
}

function normalizePathname(value) {
  const pathname = String(value || "/");
  return pathname.startsWith("/") ? pathname : `/${pathname}`;
}

function locationFromWindow() {
  if (typeof window === "undefined") {
    return { pathname: "/", search: "", hash: "", state: null, key: "server" };
  }
  makeServerPathSafe();
  const route = hashRoute() || parseRoute(
    window.location.pathname === "/index.html"
      ? "/"
      : `${window.location.pathname || "/"}${window.location.search || ""}`,
  );
  return {
    pathname: route.pathname,
    search: route.search,
    hash: route.hash,
    state: window.history.state?.state ?? null,
    key: String(window.history.state?.key || `history-${locationKey}`),
  };
}

function resolveTarget(to, current) {
  if (to && typeof to === "object") {
    return {
      pathname: normalizePathname(to.pathname ?? current.pathname),
      search: String(to.search ?? ""),
      hash: String(to.hash ?? ""),
      state: to.state ?? null,
    };
  }
  const raw = String(to ?? current.pathname);
  const url = new URL(raw, `${SITE_ORIGIN}${current.pathname}${current.search}`);
  return {
    pathname: normalizePathname(url.pathname),
    search: url.search,
    hash: url.hash,
    state: null,
  };
}

function routeHref(to, current) {
  const target = resolveTarget(to, current);
  return `#${target.pathname}${target.search}${target.hash}`;
}

export function BrowserRouter({ children }) {
  const [location, setLocation] = useState(locationFromWindow);

  useEffect(() => {
    const onLocationChange = () => setLocation(locationFromWindow());
    window.addEventListener("popstate", onLocationChange);
    window.addEventListener("hashchange", onLocationChange);
    return () => {
      window.removeEventListener("popstate", onLocationChange);
      window.removeEventListener("hashchange", onLocationChange);
    };
  }, []);

  const navigate = useCallback((to, options = {}) => {
    if (typeof to === "number") {
      window.history.go(to);
      return;
    }
    const current = locationFromWindow();
    const target = resolveTarget(to, current);
    const state = options.state ?? target.state ?? null;
    const next = {
      pathname: target.pathname,
      search: target.search,
      hash: target.hash,
      state,
      key: `nav-${++locationKey}`,
    };
    const historyState = { state, key: next.key };
    if (options.replace) {
      window.history.replaceState(historyState, "", routeHref(to, current));
    } else {
      window.history.pushState(historyState, "", routeHref(to, current));
    }
    setLocation(next);
  }, []);

  const value = useMemo(() => ({ location, navigate }), [location, navigate]);
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

export function useLocation() {
  const context = useContext(RouterContext);
  if (!context) throw new Error("useLocation must be used inside BrowserRouter");
  return context.location;
}

export function useNavigate() {
  const context = useContext(RouterContext);
  if (!context) throw new Error("useNavigate must be used inside BrowserRouter");
  return context.navigate;
}

function clickableLink(event, target) {
  return event.button === 0 &&
    !event.defaultPrevented &&
    !event.metaKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    (!target || target === "_self");
}

export function Link({
  to,
  replace = false,
  state,
  onClick,
  target,
  children,
  ...props
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const href = routeHref(to, location);
  return (
    <a
      {...props}
      href={href}
      target={target}
      onClick={(event) => {
        onClick?.(event);
        if (!clickableLink(event, target)) return;
        event.preventDefault();
        navigate(to, { replace, state });
      }}
    >
      {typeof children === "function" ? children({ isActive: false }) : children}
    </a>
  );
}

function isNavActive(pathname, to, end) {
  const target = normalizePathname(String(to || "/").split("?")[0]);
  if (pathname === target) return true;
  if (end) return false;
  if (target === "/") return pathname === "/";
  return pathname.startsWith(`${target}/`);
}

export function NavLink({
  to,
  end = false,
  className,
  style,
  children,
  onClick,
  target,
  replace,
  state,
  ...props
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const isActive = isNavActive(location.pathname, to, end);
  const href = routeHref(to, location);
  return (
    <a
      {...props}
      href={href}
      target={target}
      aria-current={isActive ? "page" : undefined}
      className={typeof className === "function" ? className({ isActive }) : className}
      style={typeof style === "function" ? style({ isActive }) : style}
      onClick={(event) => {
        onClick?.(event);
        if (!clickableLink(event, target)) return;
        event.preventDefault();
        navigate(to, { replace, state });
      }}
    >
      {typeof children === "function" ? children({ isActive }) : children}
    </a>
  );
}

function matchPath(pattern, pathname) {
  const current = normalizePathname(pathname).replace(/\/+$/, "") || "/";
  const route = normalizePathname(pattern).replace(/\/+$/, "") || "/";
  if (route === "*") return { params: { "*": current.slice(1) } };
  if (route === current) return { params: {} };
  const routeParts = route.split("/").filter(Boolean);
  const currentParts = current.split("/").filter(Boolean);
  if (routeParts.length !== currentParts.length) return null;
  const params = {};
  for (let index = 0; index < routeParts.length; index += 1) {
    const part = routeParts[index];
    if (part === "*") {
      params["*"] = currentParts.slice(index).join("/");
      return { params };
    }
    if (part.startsWith(":")) {
      params[part.slice(1)] = decodeURIComponent(currentParts[index]);
    } else if (part !== currentParts[index]) {
      return null;
    }
  }
  return { params };
}

export function Routes({ children }) {
  const location = useLocation();
  const routes = React.Children.toArray(children);
  let fallback = null;
  for (const route of routes) {
    if (!route?.props?.path) continue;
    const match = matchPath(route.props.path, location.pathname);
    if (!match) {
      if (route.props.path === "*") fallback = route;
      continue;
    }
    return (
      <MatchContext.Provider value={match.params}>
        {route.props.element}
      </MatchContext.Provider>
    );
  }
  if (fallback) {
    return (
      <MatchContext.Provider value={{ "*": location.pathname.slice(1) }}>
        {fallback.props.element}
      </MatchContext.Provider>
    );
  }
  return null;
}

const MatchContext = createContext({});

export function Route() {
  return null;
}

export function useParams() {
  return useContext(MatchContext);
}

export function useSearchParams(defaults) {
  const location = useLocation();
  const navigate = useNavigate();
  const params = useMemo(
    () => new URLSearchParams(location.search || String(defaults || "")),
    [location.search, defaults],
  );
  const setParams = useCallback((next, options = {}) => {
    const value = typeof next === "function" ? next(new URLSearchParams(params)) : next;
    const search = value instanceof URLSearchParams ? value.toString() : new URLSearchParams(value).toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : "", hash: location.hash }, options);
  }, [location.hash, location.pathname, navigate, params]);
  return [params, setParams];
}
