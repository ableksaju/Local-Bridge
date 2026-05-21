/**
 * LocalBridge Tests
 * Basic tests to verify the functionality of LocalBridge
 */

const LocalBridgeServer = require('../lib/server');
const LocalBridgeClient = require('../lib/client');
const http = require('http');
const chalkModule = require('chalk');
const chalk = chalkModule.default || chalkModule;

// Simple test server that responds to requests
function createTestServer(port) {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            const chunks = [];

            req.on('data', chunk => chunks.push(chunk));
            req.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf8');

                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    message: 'Hello from LocalBridge!',
                    path: req.url,
                    method: req.method,
                    body,
                    timestamp: Date.now()
                }));
            });
        });

        server.listen(port, () => {
            console.log(chalk.green('[TEST] Test server started on port ' + port));
            resolve(server);
        });
    });
}

// Run tests
async function runTests() {
    console.log('\n' + chalk.cyan('='.repeat(60)));
    console.log(chalk.cyan('          LocalBridge Test Suite'));
    console.log(chalk.cyan('='.repeat(60)) + '\n');

    let passed = 0;
    let failed = 0;
    const testPort = 3456;
    const serverPort = 8765;

    try {
        // Test 1: Start server
        console.log(chalk.yellow('Test 1: Starting LocalBridge server...'));
        const server = new LocalBridgeServer({
            port: serverPort,
            host: '127.0.0.1',
            domain: 'localhost',
            publicProtocol: 'https',
            publicPort: 443
        });

        await server.start();
        console.log(chalk.green('  ✓ Server started successfully\n'));
        passed++;

        // Test 2: Start test HTTP server
        console.log(chalk.yellow('Test 2: Starting test HTTP server...'));
        const testServer = await createTestServer(testPort);
        console.log(chalk.green('  ✓ Test server started successfully\n'));
        passed++;

        // Test 3: Create tunnel
        console.log(chalk.yellow('Test 3: Creating tunnel...'));
        const client = new LocalBridgeClient({
            serverUrl: 'ws://127.0.0.1:' + serverPort,
            localPort: testPort,
            subdomain: 'testapp'
        });

        const publicUrl = await client.connect();
        console.log(chalk.green('  ✓ Tunnel created successfully'));
        console.log(chalk.cyan('    Public URL: ' + publicUrl + '\n'));
        passed++;

        // Test 4: Verify tunnel status
        console.log(chalk.yellow('Test 4: Checking tunnel status...'));
        const status = client.getStatus();
        if (status.connected && status.publicUrl === 'https://testapp.localhost') {
            console.log(chalk.green('  ✓ Tunnel status is correct\n'));
            passed++;
        } else {
            throw new Error('Tunnel status incorrect');
        }

        // Test 5: Verify server tunnels list
        console.log(chalk.yellow('Test 5: Checking server tunnels list...'));
        const tunnels = server.getTunnels();
        if (tunnels.length === 1 && tunnels[0].subdomain === 'testapp') {
            console.log(chalk.green('  ✓ Server tunnels list is correct\n'));
            passed++;
        } else {
            throw new Error('Server tunnels list incorrect');
        }

        // Test 6: Make HTTP request through tunnel
        console.log(chalk.yellow('Test 6: Making HTTP request through tunnel...'));

        // We need to make a request to the server with the correct host header
        const response = await new Promise((resolve, reject) => {
            const options = {
                hostname: '127.0.0.1',
                port: serverPort,
                path: '/test/path?query=value',
                method: 'GET',
                headers: {
                    'Host': 'testapp.localhost:' + serverPort
                }
            };

            const req = http.request(options, (res) => {
                let data = '';
                res.on('data', chunk => data += chunk);
                res.on('end', () => {
                    try {
                        const parsed = JSON.parse(data);
                        resolve(parsed);
                    } catch (e) {
                        reject(new Error('Invalid response: ' + data));
                    }
                });
            });

            req.on('error', reject);
            req.setTimeout(5000, () => {
                req.destroy();
                reject(new Error('Request timeout'));
            });
            req.end();
        });

        if (response.message === 'Hello from LocalBridge!') {
            console.log(chalk.green('  ✓ HTTP request through tunnel successful\n'));
            passed++;
        } else {
            throw new Error('Unexpected response: ' + JSON.stringify(response));
        }

        // Test 7: Make POST request with body through tunnel
        console.log(chalk.yellow('Test 7: Making POST request with body through tunnel...'));
        const postResponse = await new Promise((resolve, reject) => {
            const requestBody = JSON.stringify({ ok: true });
            const options = {
                hostname: '127.0.0.1',
                port: serverPort,
                path: '/submit',
                method: 'POST',
                headers: {
                    'Host': 'testapp.localhost:' + serverPort,
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(requestBody)
                }
            };

            const req = http.request(options, (res) => {
                let data = '';
                res.on('data', chunk => data += chunk);
                res.on('end', () => {
                    try {
                        resolve(JSON.parse(data));
                    } catch (e) {
                        reject(new Error('Invalid response: ' + data));
                    }
                });
            });

            req.on('error', reject);
            req.setTimeout(5000, () => {
                req.destroy();
                reject(new Error('Request timeout'));
            });
            req.write(requestBody);
            req.end();
        });

        if (postResponse.method === 'POST' && postResponse.body === JSON.stringify({ ok: true })) {
            console.log(chalk.green('  ✓ POST request body through tunnel successful\n'));
            passed++;
        } else {
            throw new Error('Unexpected POST response: ' + JSON.stringify(postResponse));
        }

        // Cleanup
        console.log(chalk.yellow('Cleaning up...'));
        client.close();
        testServer.close();
        await server.stop();
        console.log(chalk.green('  ✓ Cleanup complete\n'));

    } catch (error) {
        console.log(chalk.red('  ✗ Test failed: ' + error.message));
        console.log(chalk.red(error.stack + '\n'));
        failed++;
    }

    // Print summary
    console.log(chalk.cyan('='.repeat(60)));
    console.log(chalk.cyan('                    Test Summary'));
    console.log(chalk.cyan('='.repeat(60)));
    console.log(chalk.cyan('  Passed: ') + chalk.green(passed));
    console.log(chalk.cyan('  Failed: ') + (failed > 0 ? chalk.red(failed) : chalk.green(0)));
    console.log(chalk.cyan('='.repeat(60)) + '\n');

    process.exit(failed > 0 ? 1 : 0);
}

// Run the tests
runTests();
