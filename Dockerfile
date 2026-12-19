# API only: this image contains server/ and nothing else, so no frontend file can ever be served from the VM.
FROM node:22-alpine
ENV NODE_ENV=production PORT=3000 DB_FILE=/data/qualtech.db
WORKDIR /app
COPY server ./server
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s CMD sh -c 'wget -qO- --header "Authorization: Basic $(printf ":%s" "$QT_PASSWORD" | base64)" http://127.0.0.1:3000/api/health | grep -q "\"ok\":true"'
CMD ["node", "--disable-warning=ExperimentalWarning", "server/server.ts"]
