// What @tanstack/router-plugin generates from src/routes (the same shape), written by hand so the fixture needs no
// codegen step.
import { Route as rootRouteImport } from "./routes/__root.js";
import { Route as IndexRouteImport } from "./routes/index.js";
import { Route as InvoicesRouteImport } from "./routes/invoices.js";
import { Route as ReportsRouteImport } from "./routes/reports.js";

const IndexRoute = IndexRouteImport.update({ id: "/", path: "/", getParentRoute: () => rootRouteImport } as never);
const InvoicesRoute = InvoicesRouteImport.update({ id: "/invoices", path: "/invoices", getParentRoute: () => rootRouteImport } as never);
const ReportsRoute = ReportsRouteImport.update({ id: "/reports", path: "/reports", getParentRoute: () => rootRouteImport } as never);

export const routeTree = rootRouteImport._addFileChildren({ IndexRoute, InvoicesRoute, ReportsRoute });
