-- 0022 · vínculo com a Central de Acesso (04/11/2026) — ver server/central.ts
CREATE TABLE IF NOT EXISTS `central_links` (
  `userId` int NOT NULL,
  `centralId` varchar(36) NOT NULL,
  `refreshToken` text,
  `checkedAt` timestamp NOT NULL DEFAULT (now()),
  `createdAt` timestamp NOT NULL DEFAULT (now()),
  CONSTRAINT `central_links_userId` PRIMARY KEY(`userId`),
  CONSTRAINT `central_links_centralId_unique` UNIQUE(`centralId`)
);
