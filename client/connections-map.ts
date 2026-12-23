import { connectionsView } from "./connections-list";
import type { ConnectionsModel } from "./connections-model";
import { START } from "./connections-state";

/** The page as the map of the tab it replaced was asked for; see `connectionsView`, with which it goes. */
export const mapView = (model: ConnectionsModel, _chosen: null) => connectionsView(model, START);
