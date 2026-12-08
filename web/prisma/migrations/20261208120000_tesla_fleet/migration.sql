-- CreateTable
CREATE TABLE `TeslaSettings` (
    `id` VARCHAR(191) NOT NULL,
    `clientId` VARCHAR(255) NULL,
    `clientSecretSealed` TEXT NULL,
    `region` VARCHAR(8) NULL,
    `publicKeyPem` TEXT NULL,
    `privateKeySealed` TEXT NULL,
    `keyCreatedAt` DATETIME(3) NULL,
    `partnerDomain` VARCHAR(255) NULL,
    `partnerRegisteredAt` DATETIME(3) NULL,
    `accessTokenSealed` TEXT NULL,
    `refreshTokenSealed` TEXT NULL,
    `tokenExpiresAt` DATETIME(3) NULL,
    `tokenScope` VARCHAR(500) NULL,
    `connectedAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `TeslaVehicle` (
    `id` VARCHAR(191) NOT NULL,
    `vin` VARCHAR(17) NOT NULL,
    `displayName` VARCHAR(120) NULL,
    `state` VARCHAR(16) NULL,
    `stateAt` DATETIME(3) NULL,
    `dataJson` MEDIUMTEXT NULL,
    `dataAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `TeslaVehicle_vin_key`(`vin`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
