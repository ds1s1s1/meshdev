FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* tsconfig.base.json ./
COPY packages/protocol/package.json packages/protocol/tsconfig.json ./packages/protocol/
COPY packages/hub/package.json packages/hub/tsconfig.json ./packages/hub/
COPY packages/runner/package.json packages/runner/tsconfig.json ./packages/runner/
COPY packages/bridge-claude/package.json packages/bridge-claude/tsconfig.json ./packages/bridge-claude/
COPY packages/bridge-antigravity/package.json packages/bridge-antigravity/tsconfig.json ./packages/bridge-antigravity/
COPY packages/desktop/package.json ./packages/desktop/
RUN npm ci
COPY packages ./packages
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3847
ENV MESHDEV_HOST=0.0.0.0
ENV MESHDEV_DB_PATH=/app/data/meshdev.sqlite
RUN mkdir -p /app/data && chown -R node:node /app
COPY --chown=node:node --from=build /app/package.json ./
COPY --chown=node:node --from=build /app/node_modules ./node_modules
COPY --chown=node:node --from=build /app/packages/protocol/dist ./packages/protocol/dist
COPY --chown=node:node --from=build /app/packages/protocol/package.json ./packages/protocol/package.json
COPY --chown=node:node --from=build /app/packages/hub/dist ./packages/hub/dist
COPY --chown=node:node --from=build /app/packages/hub/package.json ./packages/hub/package.json
COPY --chown=node:node --from=build /app/packages/web-ui ./packages/web-ui
USER node
VOLUME ["/app/data"]
EXPOSE 3847
CMD ["node", "packages/hub/dist/index.js"]
