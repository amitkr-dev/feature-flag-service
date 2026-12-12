FROM node:20-alpine AS build
WORKDIR /repo
COPY package.json package-lock.json* tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/dashboard/package.json apps/dashboard/
RUN npm ci --workspace @ffs/shared --workspace @ffs/dashboard --include-workspace-root
COPY packages/shared packages/shared
COPY apps/dashboard apps/dashboard
RUN npm run build -w @ffs/shared && npm run build -w @ffs/dashboard

FROM nginx:1.27-alpine
COPY apps/dashboard/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/dashboard/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
