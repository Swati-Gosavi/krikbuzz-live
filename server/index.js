import { config } from './config.js';
import { createApp } from './app.js';

const app = await createApp(config);
app.server.listen(config.port, () => {
  app.startSimulator();
  console.log(`Krikbuzz Live on http://localhost:${config.port} (AI providers: ${config.llm.length})`);
});

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { app.close(); process.exit(0); });
