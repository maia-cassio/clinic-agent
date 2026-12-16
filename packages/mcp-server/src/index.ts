#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer, HttpScheduleProvider } from './server.js';

const apiUrl = process.env.CLINIC_API_URL ?? 'http://localhost:3333';
await createServer(new HttpScheduleProvider(apiUrl)).connect(new StdioServerTransport());
