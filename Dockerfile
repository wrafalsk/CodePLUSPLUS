# SpotSwap: one small Node process. The app has no dependencies, so there is
# nothing to install — the image is Node plus these files.
FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY public ./public

# Accounts are kept in this file. /data has to be a persistent disk (a
# "volume") attached by the host: without one, the file lives inside the
# container and is lost every time the app is redeployed. The server says so
# in its log at startup if that is the case.
ENV DATA_FILE=/data/spotswap.json
RUN mkdir -p /data

# The process runs as the image's default user because hosts attach volumes
# owned by root, and it has to be able to write there. On a machine you
# control, run it as another user with `docker run --user` and a volume that
# user owns.

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/healthz" > /dev/null || exit 1

CMD ["node", "server/server.js"]
