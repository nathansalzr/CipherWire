// Three in a row. Set TEST_PORT to run the browser tests twice at once on one computer.
const first = Number(process.env.TEST_PORT ?? 5174);
export const PORTS = { modules: first, relay: first + 1, site: first + 2 };
