/**
 * LocalBridge Server
 * The public-facing server that receives external requests and forwards them through the tunnel
 */

const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const { v4: uuidv4 } = require('uuid');
const chalkModule = require('chalk');
const chalk = chalkModule.default || chalkModule;
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const pkg = require('../package.json');

class LocalBridgeServer {
    constructor(options = {}) {
        this.port = options.port || 8080;
        this.host = options.host || '0.0.0.0';
        this.domain = options.domain || 'localhost';
        this.publicProtocol = options.publicProtocol || 'http';
        this.publicPort = options.publicPort === undefined ? this.port : options.publicPort;
        this.app = express();
        this.server = http.createServer(this.app);
        this.wss = new WebSocket.Server({ server: this.server, path: '/_tunnel' });

        // Active tunnels: Map<subdomain, { ws, localPort, authToken }>
        this.tunnels = new Map();

        // Pending connections: Map<connectionId, { request, response, subdomain }>
        this.pendingConnections = new Map();
        this.heartbeatInterval = null;

        this.setupMiddleware();
        this.setupWebSocket();
        this.setupRoutes();

        this.startHeartbeat();
    }

    setupMiddleware() {
        this.app.use(helmet({
            contentSecurityPolicy: false,
            crossOriginEmbedderPolicy: false
        }));
        this.app.use(cors());
        this.app.use(compression());
        this.app.use(express.raw({
            type: '*/*',
            limit: '10mb'
        }));
    }

    setupWebSocket() {
        this.wss.on('connection', (ws, req) => {
            let tunnelId = null;
            let subdomain = null;

            ws.on('message', (data) => {
                try {
                    const message = JSON.parse(data.toString());

                    switch (message.type) {
                        case 'register':
                            subdomain = message.subdomain || uuidv4().slice(0, 8);
                            tunnelId = message.tunnelId || uuidv4();

                            // Check if subdomain is available
                            if (this.tunnels.has(subdomain)) {
                                ws.send(JSON.stringify({
                                    type: 'error',
                                    message: `Subdomain '${subdomain}' is already taken`
                                }));
                                ws.close();
                                return;
                            }

                            this.tunnels.set(subdomain, {
                                ws,
                                localPort: message.port,
                                tunnelId,
                                authToken: message.authToken || null,
                                registeredAt: Date.now(),
                                lastHeartbeat: Date.now()
                            });

                            ws.send(JSON.stringify({
                                type: 'registered',
                                tunnelId,
                                subdomain,
                                publicUrl: this.buildPublicUrl(subdomain)
                            }));

                            console.log(chalk.green(`[TUNNEL] New tunnel registered: ${subdomain}.${this.domain} -> localhost:${message.port}`));
                            break;

                        case 'response':
                            // Forward response from local server back to the external client
                            const pending = this.pendingConnections.get(message.connectionId);
                            if (pending && pending.res) {
                                // Clear timeout if exists
                                if (pending.timeout) {
                                    clearTimeout(pending.timeout);
                                }

                                // Set headers if provided
                                if (message.statusCode) {
                                    pending.res.statusCode = message.statusCode;
                                }
                                if (message.headers) {
                                    Object.keys(message.headers).forEach(key => {
                                        pending.res.setHeader(key, message.headers[key]);
                                    });
                                }

                                // Decode and write body (base64 encoded)
                                if (message.body) {
                                    const bodyBuffer = Buffer.from(message.body, 'base64');
                                    pending.res.write(bodyBuffer);
                                }

                                if (message.end) {
                                    pending.res.end();
                                    this.pendingConnections.delete(message.connectionId);
                                }
                            }
                            break;

                        case 'heartbeat':
                            const tunnel = this.tunnels.get(subdomain);
                            if (tunnel) {
                                tunnel.lastHeartbeat = Date.now();
                            }
                            break;

                        default:
                            console.log(chalk.yellow(`[TUNNEL] Unknown message type: ${message.type}`));
                    }
                } catch (error) {
                    console.error(chalk.red('[TUNNEL] Error processing message:'), error.message);
                }
            });

            ws.on('close', () => {
                if (subdomain) {
                    this.tunnels.delete(subdomain);
                    console.log(chalk.yellow(`[TUNNEL] Tunnel closed: ${subdomain}.${this.domain}`));
                }
            });

            ws.on('error', (error) => {
                console.error(chalk.red('[TUNNEL] WebSocket error:'), error.message);
            });
        });
    }

    setupRoutes() {
        // Health check endpoint
        this.app.get('/health', (req, res) => {
            res.json({ status: 'ok', tunnels: this.tunnels.size });
        });

        // API to list active tunnels
        this.app.get('/api/tunnels', (req, res) => {
            const tunnels = [];
            for (const [subdomain, tunnel] of this.tunnels) {
                tunnels.push({
                    subdomain,
                    localPort: tunnel.localPort,
                    registeredAt: tunnel.registeredAt,
                    url: this.buildPublicUrl(subdomain)
                });
            }
            res.json(tunnels);
        });

        // Catch-all middleware to forward requests through tunnel
        // This must be added after specific routes
        this.app.use((req, res) => {
            this.handleRequest(req, res);
        });
    }

    handleRequest(req, res) {
        // Extract subdomain from host
        const host = req.get('host') || req.headers.host;
        const subdomain = this.extractSubdomain(host);

        if (!subdomain) {
            res.status(400).send('Invalid host header');
            return;
        }

        const tunnel = this.tunnels.get(subdomain);
        if (!tunnel || !tunnel.ws || tunnel.ws.readyState !== WebSocket.OPEN) {
            res.status(502).send('Tunnel not available');
            return;
        }

        // Create a unique connection ID
        const connectionId = uuidv4();

        // Store pending connection
        this.pendingConnections.set(connectionId, {
            req,
            res,
            subdomain,
            timeout: setTimeout(() => {
                res.status(504).send('Gateway timeout');
                this.pendingConnections.delete(connectionId);
            }, 30000)
        });

        // Forward request to tunnel client
        const message = {
            type: 'request',
            connectionId,
            method: req.method,
            path: req.originalUrl,
            headers: req.headers,
            query: req.query,
            body: Buffer.isBuffer(req.body) && req.body.length > 0 ? req.body.toString('base64') : null,
            bodyEncoding: 'base64'
        };

        try {
            tunnel.ws.send(JSON.stringify(message));
        } catch (error) {
            console.error(chalk.red('[TUNNEL] Error sending request:'), error.message);
            res.status(500).send('Error forwarding request');
            this.pendingConnections.delete(connectionId);
        }
    }

    extractSubdomain(host) {
        if (!host) return null;

        // Remove port if present
        const hostname = host.split(':')[0];

        // If it's just localhost or IP, no subdomain
        if (hostname === 'localhost' || hostname === '127.0.0.1' ||
            hostname === '0.0.0.0' || !hostname.includes('.')) {
            return null;
        }

        // Extract subdomain (first part before the domain)
        const parts = hostname.split('.');
        if (parts.length >= 2) {
            return parts[0];
        }

        return null;
    }

    buildPublicUrl(subdomain) {
        const port = String(this.publicPort || '');
        const shouldShowPort = port && !(
            (this.publicProtocol === 'https' && port === '443') ||
            (this.publicProtocol === 'http' && port === '80')
        );
        const portSuffix = shouldShowPort ? ':' + port : '';

        return `${this.publicProtocol}://${subdomain}.${this.domain}${portSuffix}`;
    }

    startHeartbeat() {
        this.heartbeatInterval = setInterval(() => {
            const now = Date.now();
            for (const [subdomain, tunnel] of this.tunnels) {
                if (now - tunnel.lastHeartbeat > 60000) {
                    // Tunnel seems dead, close it
                    console.log(chalk.red(`[TUNNEL] Tunnel timeout: ${subdomain}.${this.domain}`));
                    tunnel.ws.terminate();
                    this.tunnels.delete(subdomain);
                } else if (now - tunnel.lastHeartbeat > 30000) {
                    // Send heartbeat ping
                    try {
                        tunnel.ws.send(JSON.stringify({ type: 'ping' }));
                    } catch (e) {
                        // Connection might be closed
                    }
                }
            }
        }, 10000);
    }

    start() {
        return new Promise((resolve, reject) => {
            const onError = (error) => {
                this.server.off('listening', onListening);
                reject(error);
            };

            const onListening = () => {
                this.server.off('error', onError);
                const banner = `
╔═══════════════════════════════════════════════════════════╗
║                                                           ║
║   LocalBridge Server v${pkg.version}                               ║
║                                                           ║
║   Listening on: ${chalk.cyan('http://' + this.host + ':' + this.port)}                    ║
║   Domain: ${chalk.cyan(this.domain)}                                      ║
║   Public URLs: ${chalk.cyan(this.publicProtocol + '://<subdomain>.' + this.domain)}                   ║
║                                                           ║
╚═══════════════════════════════════════════════════════════╝
                `;
                console.log(chalk.green(banner));
                resolve(this.server);
            };

            this.server.once('error', onError);
            this.server.once('listening', onListening);
            this.server.listen(this.port, this.host);
        });
    }

    stop() {
        return new Promise((resolve) => {
            if (this.heartbeatInterval) {
                clearInterval(this.heartbeatInterval);
                this.heartbeatInterval = null;
            }

            this.wss.close();
            this.server.close(() => {
                console.log(chalk.yellow('[TUNNEL] Server stopped'));
                resolve();
            });
        });
    }

    getTunnels() {
        const tunnels = [];
        for (const [subdomain, tunnel] of this.tunnels) {
            tunnels.push({
                subdomain,
                localPort: tunnel.localPort,
                url: this.buildPublicUrl(subdomain)
            });
        }
        return tunnels;
    }
}

module.exports = LocalBridgeServer;
