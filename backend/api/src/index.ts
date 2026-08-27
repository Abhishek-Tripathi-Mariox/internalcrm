import { app } from './app';
import { config } from './config';
import { startDayRollover } from './services/dayRollover';

app.listen(config.port, () => {
  console.log(`MarioX API listening on http://localhost:${config.port}`);
  // Started with the server, not imported by it: the test suite loads `app`
  // directly, and a background sweep running through those tests would close
  // days out from under them.
  startDayRollover();
});
