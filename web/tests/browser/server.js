// The real relay and the built page for the browser tests, which all come from one address
// and would run into its limits for one visitor.
import { createRelay } from '../../relay/relay.js';
import { loadFiles } from '../../relay/site.js';

const relay = createRelay({
  publicOrigin: 'http://localhost:5176',
  trustProxy: false,
  files: loadFiles('node_modules/.test-site'),
  limits: { joinsPerMinute: 10_000, connectionsPerAddress: 200, socketsPerAddress: 400 },
});
relay.server.listen(5176, '127.0.0.1');
