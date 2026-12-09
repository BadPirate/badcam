-- CreateTable
CREATE TABLE `auth_user` (
    `id` VARCHAR(191) NOT NULL,
    `name` TEXT NOT NULL,
    `email` VARCHAR(191) NOT NULL,
    `emailVerified` BOOLEAN NOT NULL DEFAULT false,
    `image` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `auth_user_email_key`(`email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `auth_session` (
    `id` VARCHAR(191) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `token` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `ipAddress` TEXT NULL,
    `userAgent` TEXT NULL,
    `userId` VARCHAR(191) NOT NULL,

    UNIQUE INDEX `auth_session_token_key`(`token`),
    INDEX `auth_session_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `auth_account` (
    `id` VARCHAR(191) NOT NULL,
    `accountId` TEXT NOT NULL,
    `providerId` TEXT NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `accessToken` TEXT NULL,
    `refreshToken` TEXT NULL,
    `idToken` TEXT NULL,
    `accessTokenExpiresAt` DATETIME(3) NULL,
    `refreshTokenExpiresAt` DATETIME(3) NULL,
    `scope` TEXT NULL,
    `password` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `auth_account_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `auth_verification` (
    `id` VARCHAR(191) NOT NULL,
    `identifier` VARCHAR(255) NOT NULL,
    `value` TEXT NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `auth_verification_identifier_idx`(`identifier`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `auth_jwks` (
    `id` VARCHAR(191) NOT NULL,
    `publicKey` TEXT NOT NULL,
    `privateKey` TEXT NOT NULL,
    `createdAt` DATETIME(3) NOT NULL,
    `expiresAt` DATETIME(3) NULL,
    `alg` VARCHAR(32) NULL,
    `crv` VARCHAR(32) NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `auth_oauth_client` (
    `id` VARCHAR(191) NOT NULL,
    `clientId` VARCHAR(512) NOT NULL,
    `clientSecret` TEXT NULL,
    `clientDiscoveryId` TEXT NULL,
    `disabled` BOOLEAN NULL DEFAULT false,
    `skipConsent` BOOLEAN NULL,
    `enableEndSession` BOOLEAN NULL,
    `subjectType` VARCHAR(32) NULL,
    `scopes` TEXT NULL,
    `clientCredentialsScopes` TEXT NULL,
    `userId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NULL,
    `name` TEXT NULL,
    `uri` TEXT NULL,
    `icon` TEXT NULL,
    `contacts` TEXT NULL,
    `tos` TEXT NULL,
    `policy` TEXT NULL,
    `softwareId` TEXT NULL,
    `softwareVersion` TEXT NULL,
    `softwareStatement` TEXT NULL,
    `redirectUris` TEXT NOT NULL,
    `postLogoutRedirectUris` TEXT NULL,
    `backchannelLogoutUri` TEXT NULL,
    `backchannelLogoutSessionRequired` BOOLEAN NULL,
    `tokenEndpointAuthMethod` VARCHAR(64) NULL,
    `applicationType` VARCHAR(32) NULL,
    `jwks` TEXT NULL,
    `jwksUri` TEXT NULL,
    `grantTypes` TEXT NULL,
    `responseTypes` TEXT NULL,
    `requirePKCE` BOOLEAN NULL,
    `dpopBoundAccessTokens` BOOLEAN NULL DEFAULT false,
    `referenceId` VARCHAR(255) NULL,
    `metadata` TEXT NULL,

    UNIQUE INDEX `auth_oauth_client_clientId_key`(`clientId`),
    INDEX `auth_oauth_client_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `auth_oauth_resource` (
    `id` VARCHAR(191) NOT NULL,
    `identifier` VARCHAR(255) NOT NULL,
    `name` TEXT NOT NULL,
    `accessTokenTtl` INTEGER NULL,
    `refreshTokenTtl` INTEGER NULL,
    `signingAlgorithm` VARCHAR(32) NULL,
    `signingKeyId` VARCHAR(255) NULL,
    `allowedScopes` TEXT NULL,
    `customClaims` TEXT NULL,
    `dpopBoundAccessTokensRequired` BOOLEAN NULL DEFAULT false,
    `disabled` BOOLEAN NULL DEFAULT false,
    `createdAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NULL,
    `policyVersion` INTEGER NULL DEFAULT 1,
    `metadata` TEXT NULL,

    UNIQUE INDEX `auth_oauth_resource_identifier_key`(`identifier`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `auth_oauth_client_resource` (
    `id` VARCHAR(191) NOT NULL,
    `clientId` VARCHAR(512) NOT NULL,
    `resourceId` VARCHAR(255) NOT NULL,
    `metadata` TEXT NULL,
    `createdAt` DATETIME(3) NULL,

    INDEX `auth_oauth_client_resource_resourceId_idx`(`resourceId`),
    UNIQUE INDEX `auth_oauth_client_resource_clientId_resourceId_key`(`clientId`, `resourceId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `auth_oauth_refresh_token` (
    `id` VARCHAR(191) NOT NULL,
    `token` VARCHAR(191) NOT NULL,
    `clientId` VARCHAR(512) NOT NULL,
    `sessionId` VARCHAR(191) NULL,
    `userId` VARCHAR(191) NOT NULL,
    `referenceId` VARCHAR(255) NULL,
    `authorizationCodeId` VARCHAR(191) NULL,
    `resources` TEXT NULL,
    `requestedUserInfoClaims` TEXT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL,
    `revoked` DATETIME(3) NULL,
    `rotatedAt` DATETIME(3) NULL,
    `rotationReplayResponse` TEXT NULL,
    `rotationReplayExpiresAt` DATETIME(3) NULL,
    `authTime` DATETIME(3) NULL,
    `confirmation` TEXT NULL,
    `scopes` TEXT NOT NULL,

    UNIQUE INDEX `auth_oauth_refresh_token_token_key`(`token`),
    INDEX `auth_oauth_refresh_token_clientId_idx`(`clientId`),
    INDEX `auth_oauth_refresh_token_sessionId_idx`(`sessionId`),
    INDEX `auth_oauth_refresh_token_userId_idx`(`userId`),
    INDEX `auth_oauth_refresh_token_authorizationCodeId_idx`(`authorizationCodeId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `auth_oauth_access_token` (
    `id` VARCHAR(191) NOT NULL,
    `token` VARCHAR(191) NOT NULL,
    `clientId` VARCHAR(512) NOT NULL,
    `sessionId` VARCHAR(191) NULL,
    `userId` VARCHAR(191) NULL,
    `referenceId` VARCHAR(255) NULL,
    `authorizationCodeId` VARCHAR(191) NULL,
    `resources` TEXT NULL,
    `requestedUserInfoClaims` TEXT NULL,
    `refreshId` VARCHAR(191) NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL,
    `revoked` DATETIME(3) NULL,
    `confirmation` TEXT NULL,
    `scopes` TEXT NOT NULL,

    UNIQUE INDEX `auth_oauth_access_token_token_key`(`token`),
    INDEX `auth_oauth_access_token_clientId_idx`(`clientId`),
    INDEX `auth_oauth_access_token_sessionId_idx`(`sessionId`),
    INDEX `auth_oauth_access_token_userId_idx`(`userId`),
    INDEX `auth_oauth_access_token_authorizationCodeId_idx`(`authorizationCodeId`),
    INDEX `auth_oauth_access_token_refreshId_idx`(`refreshId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `auth_oauth_consent` (
    `id` VARCHAR(191) NOT NULL,
    `clientId` VARCHAR(512) NOT NULL,
    `userId` VARCHAR(191) NULL,
    `referenceId` VARCHAR(255) NULL,
    `resources` TEXT NULL,
    `requestedUserInfoClaims` TEXT NULL,
    `scopes` TEXT NOT NULL,
    `createdAt` DATETIME(3) NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `auth_oauth_consent_clientId_idx`(`clientId`),
    INDEX `auth_oauth_consent_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `auth_oauth_client_assertion` (
    `id` VARCHAR(191) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `mcp_confirmation` (
    `id` VARCHAR(64) NOT NULL,
    `clientId` VARCHAR(512) NOT NULL,
    `clientName` VARCHAR(255) NULL,
    `action` VARCHAR(32) NOT NULL,
    `vehicleId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(16) NOT NULL DEFAULT 'pending',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expiresAt` DATETIME(3) NOT NULL,
    `decidedAt` DATETIME(3) NULL,
    `usedAt` DATETIME(3) NULL,

    INDEX `mcp_confirmation_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `auth_session` ADD CONSTRAINT `auth_session_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `auth_user`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `auth_account` ADD CONSTRAINT `auth_account_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `auth_user`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `auth_oauth_client` ADD CONSTRAINT `auth_oauth_client_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `auth_user`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `auth_oauth_client_resource` ADD CONSTRAINT `auth_oauth_client_resource_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `auth_oauth_client`(`clientId`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `auth_oauth_client_resource` ADD CONSTRAINT `auth_oauth_client_resource_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `auth_oauth_resource`(`identifier`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `auth_oauth_refresh_token` ADD CONSTRAINT `auth_oauth_refresh_token_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `auth_oauth_client`(`clientId`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `auth_oauth_refresh_token` ADD CONSTRAINT `auth_oauth_refresh_token_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `auth_session`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `auth_oauth_refresh_token` ADD CONSTRAINT `auth_oauth_refresh_token_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `auth_user`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `auth_oauth_access_token` ADD CONSTRAINT `auth_oauth_access_token_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `auth_oauth_client`(`clientId`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `auth_oauth_access_token` ADD CONSTRAINT `auth_oauth_access_token_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `auth_session`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `auth_oauth_access_token` ADD CONSTRAINT `auth_oauth_access_token_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `auth_user`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `auth_oauth_access_token` ADD CONSTRAINT `auth_oauth_access_token_refreshId_fkey` FOREIGN KEY (`refreshId`) REFERENCES `auth_oauth_refresh_token`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `auth_oauth_consent` ADD CONSTRAINT `auth_oauth_consent_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `auth_oauth_client`(`clientId`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `auth_oauth_consent` ADD CONSTRAINT `auth_oauth_consent_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `auth_user`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

