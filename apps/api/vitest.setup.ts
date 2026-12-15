import { Logger } from '@nestjs/common';

// Several tests deliberately trigger failures (a socket that is down, a rejected
// notification, an unreachable database) to prove they are survived. Keep the
// output readable: the assertions, not the logs, are what verify that behaviour.
Logger.overrideLogger(false);
