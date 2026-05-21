/**
 * LocalBridge
 * A reliable localhost tunneling solution to securely expose your local development server to the internet
 * 
 * @module localbridge
 */

const LocalBridgeServer = require('./server');
const LocalBridgeClient = require('./client');

/**
 * Create a new tunnel to a local port
 * @param {number} port - The local port to tunnel to
 * @param {Object} options - Configuration options
 * @param {string} options.serverUrl - The LocalBridge server URL
 * @param {string} options.localHost - The local host to forward to
 * @param {string} options.subdomain - Custom subdomain for the tunnel
 * @param {string} options.authToken - Authentication token for the tunnel
 * @param {string} options.protocol - Protocol for local server (http or https)
 * @returns {Promise<LocalBridgeClient>} The client instance
 * 
 * @example
 * const localbridge = require('@able_k_saju/local-bridge');
 * 
 * const client = await localbridge.tunnel(3000, {
 *   serverUrl: 'ws://your-server.com:8080',
 *   subdomain: 'myapp'
 * });
 * 
 * console.log('Public URL:', client.publicUrl);
 */
async function tunnel(port, options = {}) {
    const client = new LocalBridgeClient({
        serverUrl: options.serverUrl || 'ws://localhost:8080',
        localPort: port,
        localHost: options.localHost || 'localhost',
        subdomain: options.subdomain,
        authToken: options.authToken,
        protocol: options.protocol || 'http'
    });

    await client.connect();
    return client;
}

/**
 * Start a LocalBridge server
 * @param {Object} options - Configuration options
 * @param {number} options.port - Server port
 * @param {string} options.host - Server host
 * @param {string} options.domain - Domain for tunnels
 * @returns {Promise<LocalBridgeServer>} The server instance
 * 
 * @example
 * const localbridge = require('@able_k_saju/local-bridge');
 * 
 * const server = await localbridge.createServer({
 *   port: 8080,
 *   domain: 'your-domain.com'
 * });
 * 
 * console.log('Server started');
 */
async function createServer(options = {}) {
    const server = new LocalBridgeServer({
        port: options.port || 8080,
        host: options.host || '0.0.0.0',
        domain: options.domain || 'localhost'
    });

    await server.start();
    return server;
}

/**
 * LocalBridgeServer class
 * @type {typeof LocalBridgeServer}
 */
LocalBridgeServer;

/**
 * LocalBridgeClient class
 * @type {typeof LocalBridgeClient}
 */
LocalBridgeClient;

module.exports = {
    tunnel,
    createServer,
    LocalBridgeServer,
    LocalBridgeClient,

    // For convenience, export the classes directly
    Server: LocalBridgeServer,
    Client: LocalBridgeClient
};
