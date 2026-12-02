import { lazyApi } from "../shared/lazy.ts";
export const arkMessagesApi = () => lazyApi(() => import("./messages.ts"));
