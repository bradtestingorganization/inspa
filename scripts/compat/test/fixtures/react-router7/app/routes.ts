import { index, layout, type RouteConfig } from "@react-router/dev/routes";

// A layout route (the masthead and footer) around the index route (the board).
export default [layout("routes/studio.tsx", [index("routes/home.tsx")])] satisfies RouteConfig;
