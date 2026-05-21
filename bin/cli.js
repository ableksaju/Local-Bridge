#!/usr/bin/env node

/**
 * LocalBridge CLI
 * Command-line interface for creating secure tunnels to localhost
 */

const { program } = require('commander');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const chalkModule = require('chalk');
const chalk = chalkModule.default || chalkModule;
const pkg = require('../package.json');

// Import server and client
const LocalBridgeServer = require('../lib/server');
const LocalBridgeClient = require('../lib/client');

// Default configuration
const DEFAULT_SERVER_PORT = parseInt(process.env.PORT || process.env.LOCALBRIDGE_PORT || '8080', 10);
const DEFAULT_SERVER_HOST = process.env.HOST || process.env.LOCALBRIDGE_HOST || '0.0.0.0';
const DEFAULT_DOMAIN = process.env.LOCALBRIDGE_DOMAIN || 'localhost';
const CONFIG_DIR = path.join(os.homedir(), '.localbridge');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
const DEFAULT_PUBLIC_PROTOCOL = process.env.LOCALBRIDGE_PUBLIC_PROTOCOL || (process.env.RENDER ? 'https' : 'http');
const DEFAULT_PUBLIC_PORT = process.env.LOCALBRIDGE_PUBLIC_PORT ||
    (DEFAULT_PUBLIC_PROTOCOL === 'https' ? '443' : String(DEFAULT_SERVER_PORT));

function readConfig() {
    try {
        return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    } catch (error) {
        return {};
    }
}

function writeConfig(config) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2) + '\n');
}

const config = readConfig();
const DEFAULT_CLIENT_SERVER = process.env.LOCALBRIDGE_SERVER_URL || config.serverUrl || 'ws://127.0.0.1:8080';

function getJson(requestUrl) {
    return new Promise((resolve, reject) => {
        const parsedUrl = new URL(requestUrl);
        const client = parsedUrl.protocol === 'https:' ? https : http;

        const req = client.get(parsedUrl, (res) => {
            const chunks = [];

            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf8');

                if (res.statusCode < 200 || res.statusCode >= 300) {
                    reject(new Error('Request failed with status ' + res.statusCode));
                    return;
                }

                try {
                    resolve(JSON.parse(body));
                } catch (error) {
                    reject(new Error('Invalid JSON response: ' + error.message));
                }
            });
        });

        req.on('error', reject);
        req.setTimeout(10000, () => {
            req.destroy(new Error('Request timeout'));
        });
    });
}

function parsePort(port) {
    const parsed = parseInt(port, 10);

    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        throw new Error('Port must be a number between 1 and 65535');
    }

    return parsed;
}

function createTunnel(port, options) {
    const client = new LocalBridgeClient({
        serverUrl: options.server,
        localPort: parsePort(port),
        localHost: options.host,
        subdomain: options.subdomain,
        authToken: options.auth,
        protocol: options.protocol
    });

    process.on('SIGINT', () => {
        console.log('\n' + chalk.yellow('Shutting down tunnel...'));
        client.close();
        process.exit(0);
    });

    process.on('SIGTERM', () => {
        client.close();
        process.exit(0);
    });

    return client.connect()
        .then(() => {
            console.log(chalk.green('Tunnel is active. Press Ctrl+C to stop.'));
        });
}

program
    .name('localbridge')
    .description('A reliable localhost tunneling solution to securely expose your local development server to the internet')
    .version(pkg.version)
    .argument('[port]', 'Local port to tunnel')
    .option('-s, --subdomain <subdomain>', 'Custom subdomain for the tunnel')
    .option('--server <url>', 'LocalBridge server URL', DEFAULT_CLIENT_SERVER)
    .option('--host <host>', 'Local host to forward to', 'localhost')
    .option('--protocol <protocol>', 'Protocol for local server (http or https)', 'http')
    .option('--auth <token>', 'Authentication token for the tunnel')
    .action(async(port, options) => {
        if (!port) {
            program.outputHelp();
            console.log('\n' + chalk.green('Quick Start:\n'));
            console.log(chalk.white('  Tunnel a local app: ') + chalk.yellow('localbridge 3000 --subdomain myapp'));
            console.log(chalk.white('  Start a server:     ') + chalk.yellow('localbridge server\n'));
            return;
        }

        try {
            console.log(chalk.cyan('Connecting to LocalBridge server...'));
            await createTunnel(port, options);
        } catch (error) {
            console.error(chalk.red('Failed to create tunnel:'), error.message);
            process.exit(1);
        }
    });

// Start a tunnel (client mode)
program
    .command('tunnel <port>')
    .alias('t')
    .description('Create a tunnel to a local port')
    .option('-s, --subdomain <subdomain>', 'Custom subdomain for the tunnel')
    .option('--server <url>', 'LocalBridge server URL', DEFAULT_CLIENT_SERVER)
    .option('--host <host>', 'Local host to forward to', 'localhost')
    .option('--protocol <protocol>', 'Protocol for local server (http or https)', 'http')
    .option('--auth <token>', 'Authentication token for the tunnel')
    .action(async(port, options) => {
        try {
            console.log(chalk.cyan('Connecting to LocalBridge server...'));
            await createTunnel(port, options);
        } catch (error) {
            console.error(chalk.red('Failed to create tunnel:'), error.message);
            process.exit(1);
        }
    });

// Start the server
program
    .command('server')
    .alias('s')
    .description('Start the LocalBridge server')
    .option('-p, --port <port>', 'Server port', String(DEFAULT_SERVER_PORT))
    .option('-h, --host <host>', 'Server host', DEFAULT_SERVER_HOST)
    .option('-d, --domain <domain>', 'Domain for tunnels', DEFAULT_DOMAIN)
    .option('--public-protocol <protocol>', 'Protocol for public tunnel URLs', DEFAULT_PUBLIC_PROTOCOL)
    .option('--public-port <port>', 'Public port for tunnel URLs', DEFAULT_PUBLIC_PORT)
    .action(async(options) => {
        const server = new LocalBridgeServer({
            port: parsePort(options.port),
            host: options.host,
            domain: options.domain,
            publicProtocol: options.publicProtocol,
            publicPort: parsePort(options.publicPort)
        });

        // Handle graceful shutdown
        process.on('SIGINT', () => {
            console.log('\n' + chalk.yellow('Shutting down server...'));
            server.stop().then(() => process.exit(0));
        });

        process.on('SIGTERM', () => {
            server.stop().then(() => process.exit(0));
        });

        try {
            await server.start();
            console.log(chalk.green('Server is running. Press Ctrl+C to stop.'));
        } catch (error) {
            console.error(chalk.red('Failed to start server:'), error.message);
            process.exit(1);
        }
    });

// Start both server and client (convenience mode for local testing)
program
    .command('start <port>')
    .alias('run')
    .description('Start both server and tunnel (for local testing)')
    .option('--subdomain <subdomain>', 'Custom subdomain for the tunnel')
    .option('--host <host>', 'Local host to forward to', 'localhost')
    .option('--protocol <protocol>', 'Protocol for local server (http or https)', 'http')
    .option('--server-port <port>', 'Server port', String(DEFAULT_SERVER_PORT))
    .action(async(port, options) => {
        const serverPort = parsePort(options.serverPort);

        // Start the server
        const server = new LocalBridgeServer({
            port: serverPort,
            host: DEFAULT_SERVER_HOST,
            domain: DEFAULT_DOMAIN
        });

        try {
            await server.start();

            // Give server a moment to start
            await new Promise(resolve => setTimeout(resolve, 500));

            // Start the client
            const client = new LocalBridgeClient({
                serverUrl: 'ws://127.0.0.1:' + serverPort,
                localPort: parsePort(port),
                localHost: options.host,
                subdomain: options.subdomain,
                protocol: options.protocol
            });

            // Handle graceful shutdown
            const shutdown = () => {
                console.log('\n' + chalk.yellow('Shutting down...'));
                client.close();
                server.stop().then(() => process.exit(0));
            };

            process.on('SIGINT', shutdown);
            process.on('SIGTERM', shutdown);

            const publicUrl = await client.connect();
            console.log(chalk.green('Tunnel is active. Press Ctrl+C to stop.'));

        } catch (error) {
            console.error(chalk.red('Failed to start:'), error.message);
            process.exit(1);
        }
    });

// Show status of active tunnels
program
    .command('status')
    .description('Show status of active tunnels')
    .option('--server <url>', 'LocalBridge server URL', 'http://localhost:8080')
    .action(async(options) => {
        try {
            const tunnels = await getJson(options.server + '/api/tunnels');

            if (tunnels.length === 0) {
                console.log(chalk.yellow('No active tunnels'));
            } else {
                console.log(chalk.green('\nActive Tunnels:\n'));
                console.log(chalk.cyan('  Subdomain'.padEnd(20) + 'Local Port'.padEnd(15) + 'Public URL'));
                console.log(chalk.gray('  ' + '─'.repeat(70)));

                tunnels.forEach(tunnel => {
                    console.log(
                        chalk.white('  ' + (tunnel.subdomain + '.').padEnd(20) +
                            ('localhost:' + tunnel.localPort).padEnd(15) +
                            tunnel.url)
                    );
                });

                console.log('');
            }
        } catch (error) {
            console.error(chalk.red('Failed to get status:'), error.message);
            console.log(chalk.yellow('Make sure the LocalBridge server is running'));
        }
    });

// Save default server URL
program
    .command('config [serverUrl]')
    .description('Show or set the default LocalBridge server URL')
    .action((serverUrl) => {
        if (!serverUrl) {
            console.log(chalk.green('Default server: ') + chalk.cyan(DEFAULT_CLIENT_SERVER));
            console.log(chalk.gray('Config file: ' + CONFIG_FILE));
            return;
        }

        const nextConfig = Object.assign({}, readConfig(), { serverUrl });
        writeConfig(nextConfig);

        console.log(chalk.green('Default server saved: ') + chalk.cyan(serverUrl));
        console.log(chalk.white('Now run: ') + chalk.yellow('localbridge 3000 --subdomain myapp'));
    });

// List command help
program
    .command('list')
    .description('List all available commands')
    .action(() => {
        console.log(chalk.green('\nLocalBridge Commands:\n'));
        console.log(chalk.cyan('  <port>           ') + 'Create a tunnel to a local port');
        console.log(chalk.cyan('  tunnel <port>    ') + 'Create a tunnel to a local port');
        console.log(chalk.cyan('  server           ') + 'Start the LocalBridge server');
        console.log(chalk.cyan('  start <port>     ') + 'Start both server and tunnel (local testing)');
        console.log(chalk.cyan('  status           ') + 'Show status of active tunnels');
        console.log(chalk.cyan('  config <url>     ') + 'Save the default hosted server URL');
        console.log(chalk.cyan('  help             ') + 'Show help for a command\n');

        console.log(chalk.green('Examples:\n'));
        console.log(chalk.white('  # Start a tunnel to port 3000'));
        console.log(chalk.yellow('  localbridge 3000\n'));

        console.log(chalk.white('  # Start a tunnel with custom subdomain'));
        console.log(chalk.yellow('  localbridge 3000 --subdomain myapp\n'));

        console.log(chalk.white('  # Start the server only'));
        console.log(chalk.yellow('  localbridge server --port 8080\n'));

        console.log(chalk.white('  # Start both server and tunnel (local testing)'));
        console.log(chalk.yellow('  localbridge start 3000\n'));
    });

// Parse and run
program.parse(process.argv);
