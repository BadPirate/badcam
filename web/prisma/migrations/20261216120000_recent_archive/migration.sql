-- AlterTable
ALTER TABLE `Event`
    ADD COLUMN `archiveState` ENUM('ON_DEVICE', 'REQUESTED', 'PURGED') NULL,
    ADD COLUMN `archiveBytes` BIGINT NULL,
    ADD COLUMN `archiveCameras` VARCHAR(120) NULL,
    ADD COLUMN `archiveClips` INTEGER NULL,
    ADD COLUMN `uploadRequestedAt` DATETIME(3) NULL;

-- CreateIndex (deviceId is VARCHAR(191); the enum adds one byte: far below the 3072 byte limit)
CREATE INDEX `Event_deviceId_archiveState_idx` ON `Event`(`deviceId`, `archiveState`);
