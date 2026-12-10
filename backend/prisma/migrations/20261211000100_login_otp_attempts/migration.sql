ALTER TABLE "login_otps" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0;
UPDATE "login_otps" AS login
SET "attempts" = prior."attempts"
FROM "cod_otp_verifications" AS prior
WHERE prior."lookup_key" = 'login_otp:' || login."email" AND prior."otp" = login."otp";
