/**
 * LocalBridge Client
 * Connects to the LocalBridge server and forwards requests to the local server
 */

const WebSocket = require('ws');
const http = require('http');
const https = require('https');
const { v4: uuidv4 } = require('uuid');
const chalkModule = require('chalk');
const chalk = chalkModule.default || chalkModule;

function normalizeServerUrl(serverUrl) {
    const normalized = serverUrl.replace(/\/+$/, '');

    if (normalized.startsWith('http://')) {
        return 'ws://' + normalized.slice('http://'.length);
    }

    if (normalized.startsWith('https://')) {
        return 'wss://' + normalized.slice('https://'.length);
    }

    return normalized;
}

class LocalBridgeClient {
    constructor(options = {}) {
        this.serverUrl = normalizeServerUrl(options.serverUrl || 'ws://127.0.0.1:8080');
        this.localPort = options.localPort || 3000;
        this.localHost = options.localHost || 'localhost';
        this.subdomain = options.subdomain || null;
        this.authToken = options.authToken || null;
        this.protocol = options.protocol || 'http';

        this.ws = null;
        this.tunnelId = null;
        this.publicUrl = null;
        this.connected = false;
        this.reconnectInterval = options.reconnectInterval || 3000;
        this.maxReconnectAttempts = options.maxReconnectAttempts || Infinity;
        this.reconnectAttempts = 0;
        this.requestTimeout = options.requestTimeout || 30000;
        this.heartbeatInterval = null;
        this.shouldReconnect = true;
    }

    async connect() {
        this.shouldReconnect = true;

        return new Promise((resolve, reject) => {
            try {
                this.ws = new WebSocket(this.serverUrl + '/_tunnel');

                this.ws.on('open', () => {
                    console.log(chalk.green('[CLIENT] Connected to LocalBridge server'));

                    const registerMessage = {
                        type: 'register',
                        port: this.localPort,
                        subdomain: this.subdomain,
                        tunnelId: uuidv4(),
                        authToken: this.authToken
                    };

                    this.ws.send(JSON.stringify(registerMessage));
                });

                this.ws.on('message', async(data) => {
                    try {
                        const message = JSON.parse(data.toString());

                        switch (message.type) {
                            case 'registered':
                                this.tunnelId = message.tunnelId;
                                this.subdomain = message.subdomain;
                                this.publicUrl = message.publicUrl;
                                this.connected = true;
                                this.reconnectAttempts = 0;

                                console.log(chalk.green(`
╔═══════════════════════════════════════════════════════════╗
║                                                           ║
║   LocalBridge Tunnel Active!                              ║
║                                                           ║
║   Public URL: ${chalk.cyan(this.publicUrl)}${' '.repeat(Math.max(0, 48 - this.publicUrl.length))}║
║   Local: ${chalk.cyan(this.protocol + '://' + this.localHost + ':' + this.localPort)}${' '.repeat(Math.max(0, 49 - (this.localHost.length + String(this.localPort).length + 3)))}║
║   Tunnel ID: ${chalk.yellow(this.tunnelId.slice(0, 8))}${' '.repeat(39)}║
║                                                           ║
║   Press Ctrl+C to stop                                  ║
║                                                           ║
╚═══════════════════════════════════════════════════════════╝
                                `));

                                this.startHeartbeat();
                                resolve(this.publicUrl);
                                break;

                            case 'request':
                                await this.handleRequest(message);
                                break;

                            case 'ping':
                                this.ws.send(JSON.stringify({ type: 'heartbeat' }));
                                break;

                            case 'error':
                                console.error(chalk.red('[CLIENT] Server error:'), message.message);
                                break;

                            default:
                                console.log(chalk.yellow('[CLIENT] Unknown message type:'), message.type);
                        }
                    } catch (error) {
                        console.error(chalk.red('[CLIENT] Error processing message:'), error.message);
                    }
                });

                this.ws.on('close', () => {
                    this.connected = false;
                    console.log(chalk.yellow('[CLIENT] Disconnected from server'));

                    if (!this.shouldReconnect) {
                        return;
                    }

                    if (this.reconnectAttempts < this.maxReconnectAttempts) {
                        this.reconnectAttempts++;
                        console.log(chalk.yellow('[CLIENT] Attempting to reconnect... (' + this.reconnectAttempts + '/' + this.maxReconnectAttempts + ')'));
                        setTimeout(() => {
                            this.connect().catch(console.error);
                        }, this.reconnectInterval);
                    } else {
                        console.error(chalk.red('[CLIENT] Max reconnection attempts reached'));
                    }
                });

                this.ws.on('error', (error) => {
                    console.error(chalk.red('[CLIENT] WebSocket error:'), error.message);
                    reject(error);
                });

            } catch (error) {
                reject(error);
            }
        });
    }

    async handleRequest(message) {
        const { connectionId, method, path, headers, body, bodyEncoding } = message;
        const startTime = Date.now();

        try {
            const options = {
                hostname: this.localHost,
                port: this.localPort,
                path: path || '/',
                method: method || 'GET',
                headers: headers || {},
                timeout: this.requestTimeout,
                rejectUnauthorized: false
            };

            delete options.headers.host;
            delete options.headers['accept-encoding'];

            const lib = this.protocol === 'https' ? https : http;

            const req = lib.request(options, (res) => {
                const chunks = [];

                res.on('data', (chunk) => {
                    chunks.push(chunk);
                });

                res.on('end', () => {
                    const fullBody = Buffer.concat(chunks);
                    const duration = Date.now() - startTime;

                    console.log(chalk.gray('[REQUEST] ' + method + ' ' + path + ' -> ' + res.statusCode + ' (' + duration + 'ms)'));

                    this.ws.send(JSON.stringify({
                        type: 'response',
                        connectionId,
                        statusCode: res.statusCode,
                        headers: res.headers,
                        body: fullBody.toString('base64'),
                        end: true
                    }));
                });
            });

            req.on('error', (error) => {
                console.error(chalk.red('[REQUEST] Error: ' + method + ' ' + path), error.message);

                this.ws.send(JSON.stringify({
                    type: 'response',
                    connectionId,
                    statusCode: 502,
                    body: Buffer.from('Error forwarding request: ' + error.message).toString('base64'),
                    end: true
                }));
            });

            req.on('timeout', () => {
                req.destroy();
                console.error(chalk.red('[REQUEST] Timeout: ' + method + ' ' + path));

                this.ws.send(JSON.stringify({
                    type: 'response',
                    connectionId,
                    statusCode: 504,
                    body: Buffer.from('Request timeout').toString('base64'),
                    end: true
                }));
            });

            if (body && ['POST', 'PUT', 'PATCH'].includes(method)) {
                const bodyBuffer = bodyEncoding === 'base64' ? Buffer.from(body, 'base64') : Buffer.from(body);
                req.write(bodyBuffer);
            }

            req.end();

        } catch (error) {
            console.error(chalk.red('[CLIENT] Error handling request:'), error.message);

            this.ws.send(JSON.stringify({
                type: 'response',
                connectionId,
                statusCode: 500,
                body: Buffer.from('Internal error: ' + error.message).toString('base64'),
                end: true
            }));
        }
    }

    startHeartbeat() {
        this.heartbeatInterval = setInterval(() => {
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
                this.ws.send(JSON.stringify({ type: 'heartbeat' }));
            }
        }, 15000);
    }

    stopHeartbeat() {
        if (this.heartbeatInterval) {
            clearInterval(this.heartbeatInterval);
            this.heartbeatInterval = null;
        }
    }

    close() {
        this.stopHeartbeat();
        this.connected = false;
        this.shouldReconnect = false;

        if (this.ws) {
            this.ws.close();
            this.ws = null;
        }

        console.log(chalk.yellow('[CLIENT] Tunnel closed'));
    }

    getStatus() {
        return {
            connected: this.connected,
            publicUrl: this.publicUrl,
            subdomain: this.subdomain,
            tunnelId: this.tunnelId,
            localPort: this.localPort,
            serverUrl: this.serverUrl
        };
    }
}

module.exports = LocalBridgeClient;
