/**
 * Centralized Error Handling Middleware
 */
export const notFoundHandler = (req, res, next) => {
  const error = new Error(`Resource Not Found - ${req.originalUrl}`);
  res.status(404);
  next(error);
};

export const errorHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);
  const requestedStatus = err.status ?? err.statusCode ?? res.statusCode;
  const statusCode = Number.isInteger(requestedStatus) && requestedStatus >= 400 && requestedStatus <= 599
    ? requestedStatus
    : 500;
  const production = process.env.NODE_ENV === 'production';
  if (statusCode >= 500) console.error('Request failed:', err);
  const publicMessage = statusCode === 413 ? 'Request body is too large'
    : err.type === 'entity.parse.failed' ? 'Invalid request body'
    : statusCode >= 500 && production ? 'Internal Server Error' : err.message || 'Request failed';

  res.status(statusCode).json({
    success: false,
    message: publicMessage,
    stack: production ? null : err.stack,
  });
};
