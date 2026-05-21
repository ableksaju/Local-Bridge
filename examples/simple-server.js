/**
 * LocalBridge Example: Simple HTTP Server with Tunnel
 * 
 * This example demonstrates how to create a simple HTTP server
 * and expose it to the internet using LocalBridge.
 */

const http = require('http');
const localbridge = require('../lib/index');

// Create a simple HTTP server
const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
        message: 'Hello from LocalBridge!',
        path: req.url,
        method: req.method,
        timestamp: new Date().toISOString()
    }));
});

const PORT = 3000;

// Start the local server
server.listen(PORT, async() => {
    console.log(`Local server running on http://localhost:${PORT}`);

    try {
        // Create a tunnel to expose the server
        console.log('Creating tunnel...');

        const client = await localbridge.tunnel(PORT, {
            serverUrl: 'ws://localhost:8080', // Your LocalBridge server
            subdomain: 'myapp' // Optional: custom subdomain
        });

        console.log('\n✓ Tunnel created successfully!');
        console.log(`  Public URL: ${client.publicUrl}`);
        console.log('\nShare this URL with others to let them access your local server.');
        console.log('Press Ctrl+C to stop.\n');

        // Handle graceful shutdown
        process.on('SIGINT', () => {
            console.log('\nShutting down...');
            client.close();
            server.close(() => process.exit(0));
        });

    } catch (error) {
        console.error('Failed to create tunnel:', error.message);
        process.exit(1);
    }
});