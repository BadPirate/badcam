-- CreateTable
-- One row per OAuth client the owner has changed a setting for. No row means
-- the defaults: badcam's own confirmation for unlock, trunk and frunk is ON.
-- clientId is the primary key: VARCHAR(512) utf8mb4 is 2048 bytes, under
-- InnoDB's 3072-byte index limit.
CREATE TABLE `mcp_client_setting` (
    `clientId` VARCHAR(512) NOT NULL,
    `requireConfirm` BOOLEAN NOT NULL DEFAULT true,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`clientId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
