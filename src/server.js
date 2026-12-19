import { createApp } from "./app.js";

const stateDir = process.env.PRODUCT_STATE_DIR || "./state";
const { server } = createApp({ stateDir, version: process.env.PRODUCT_VERSION ?? "0.0.0" });
const port = Number(process.env.PORT ?? 0);
server.listen(port, "127.0.0.1", () => console.log(`listening on ${server.address().port}`));
