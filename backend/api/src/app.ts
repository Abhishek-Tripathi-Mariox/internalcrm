import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import { config } from './config';
import { errorHandler, notFoundHandler } from './lib/errors';
import { auditLogsRouter } from './routes/auditLogs';
import { authRouter } from './routes/auth';
import { broadcastsRouter } from './routes/broadcasts';
import { dashboardRouter } from './routes/dashboard';
import { departmentsRouter } from './routes/departments';
import { employeesRouter } from './routes/employees';
import { leadsRouter } from './routes/leads';
import { myRouter } from './routes/my';
import { notificationsRouter } from './routes/notifications';
import { passwordRequestsRouter } from './routes/passwordRequests';
import { projectsRouter } from './routes/projects';
import { searchRouter } from './routes/search';
import { taskOptionsRouter } from './routes/taskOptions';
import { taskActivityRouter } from './routes/taskActivity';
import { tasksRouter } from './routes/tasks';
import { workdayRouter } from './routes/workday';

export const app = express();

// Behind nginx the client IP arrives via X-Forwarded-For; without this the
// login rate limiter would count every user as 127.0.0.1.
app.set('trust proxy', 1);

app.use(
  cors({
    origin: config.corsOrigins,
    credentials: true,
  }),
);
// Raised limit for change-request attachments (data URLs, ≤10MB files).
app.use(express.json({ limit: '24mb' }));
app.use(cookieParser());

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.use('/api/auth', authRouter);
app.use('/api/broadcasts', broadcastsRouter);
app.use('/api/dashboard', dashboardRouter);
app.use('/api/departments', departmentsRouter);
app.use('/api/employees', employeesRouter);
app.use('/api/my', myRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/password-requests', passwordRequestsRouter);
app.use('/api/projects', projectsRouter);
app.use('/api/tasks', taskActivityRouter);
app.use('/api/tasks', tasksRouter);
app.use('/api/task-options', taskOptionsRouter);
app.use('/api/search', searchRouter);
app.use('/api/leads', leadsRouter);
app.use('/api/workday', workdayRouter);
app.use('/api/audit-logs', auditLogsRouter);

app.use(notFoundHandler);
app.use(errorHandler);
