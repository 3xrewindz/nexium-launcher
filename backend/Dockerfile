# Build from the repository root:
#   docker build -f backend/Dockerfile .
# The backend depends on the local @ogfn/arena package, so both folders are
# present in the build context.

FROM node:20-bookworm-slim AS build
WORKDIR /app

# Local workspace package first.
COPY arena ./arena
RUN cd arena && npm ci && npm run build

COPY backend ./backend
RUN cd backend && npm ci && npm run build

FROM node:20-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

# Runtime needs the built backend, its dependencies (including the symlinked
# @ogfn/arena package), and the SQL migrations one level up.
COPY --from=build /app/arena ./arena
COPY --from=build /app/backend/node_modules ./backend/node_modules
COPY --from=build /app/backend/dist ./backend/dist
COPY --from=build /app/backend/package.json ./backend/package.json
COPY database ./database

RUN mkdir -p /app/backend/logs && chown -R node:node /app
USER node
WORKDIR /app/backend

EXPOSE 5555 5433 5135
CMD ["node", "dist/index.js"]
