#!/usr/bin/env bash
# Adds the 7 Aurora notification templates through the notification service API.
# Usage: ./scripts/seed-aurora-templates.sh [base_url]   (default http://localhost:4000)
# Each template only uses the placeholders its caller sends; a missing one makes sending fail.
set -euo pipefail
BASE="${1:-http://localhost:4000}"

# The service only decodes the token to read "sub" (used as createdBy); it does not verify it.
SYSTEM_USER=00000000-0000-4000-8000-000000000000
b64(){ printf '%s' "$1" | base64 -w0 | tr '+/' '-_' | tr -d '='; }
TOKEN="$(b64 '{"alg":"none","typ":"JWT"}').$(b64 "{\"sub\":\"$SYSTEM_USER\"}").x"

create() {
  local out
  out=$(curl -s -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" "$BASE/notification-templates" -d "$1")
  if echo "$out" | grep -q '"status":"successful"'; then echo "OK      $2"
  elif echo "$out" | grep -q 'Template already exist'; then echo "SKIPPED $2 (already exists)"
  else echo "FAILED  $2 -> $out"; fi
}

# 1. OTP by SMS (user service: sendOTPOnMobile). Sends {OTP}, {otpExpiry}
create '{
  "context":"OTP","key":"SEND_OTP","title":"Send OTP by SMS","status":"published",
  "replacementTags":[{"name":"{OTP}","description":"One-time password"},{"name":"{otpExpiry}","description":"Minutes until the OTP expires"}],
  "sms":{"subject":"Aurora OTP","body":"Your Aurora OTP is {OTP}. It is valid for {otpExpiry} minutes. Do not share it with anyone."}
}' "OTP / SEND_OTP (sms)"

# 2. Password reset OTP (user service: forgot password).
#    SMS sends {OTP}, {otpExpiry}; email also sends {programName}, {username}
create '{
  "context":"OTP","key":"Reset_OTP","title":"Password reset OTP","status":"published",
  "replacementTags":[{"name":"{OTP}","description":"One-time password"},{"name":"{otpExpiry}","description":"Minutes until the OTP expires"},{"name":"{username}","description":"Username (email only)"},{"name":"{programName}","description":"Programme name (email only)"}],
  "sms":{"subject":"Aurora password reset","body":"Your Aurora password reset OTP is {OTP}. It is valid for {otpExpiry} minutes. Do not share it with anyone."},
  "email":{"subject":"Your password reset OTP","body":"<p>Hello {username},</p><p>We received a request to reset your password for {programName} on Aurora.</p><p>Your OTP is <strong>{OTP}</strong>. It is valid for {otpExpiry} minutes.</p><p>If you did not ask for this, you can ignore this email. Your password will not change.</p><p>Regards,<br/>Team Aurora</p>"}
}' "OTP / Reset_OTP (sms + email)"

# 3. OTP by email (user service: sendOtpOnMail). Sends {OTP}, {otpExpiry}, {programName}, {username}, {eventName}, {action}
create '{
  "context":"OTP","key":"SendOtpOnMail","title":"Send OTP by email","status":"published",
  "replacementTags":[{"name":"{OTP}","description":"One-time password"},{"name":"{otpExpiry}","description":"Minutes until the OTP expires"},{"name":"{username}","description":"Username"},{"name":"{programName}","description":"Programme name"}],
  "email":{"subject":"Your Aurora OTP","body":"<p>Hello {username},</p><p>Your OTP for {programName} on Aurora is <strong>{OTP}</strong>. It is valid for {otpExpiry} minutes.</p><p>Do not share this OTP with anyone.</p><p>Regards,<br/>Team Aurora</p>"}
}' "OTP / SendOtpOnMail (email)"

# 4. Password changed by an admin (user service: resetUserPassword). Sends {username}, {programName}
create '{
  "context":"USER","key":"OnPasswordReset","title":"Password reset confirmation","status":"published",
  "replacementTags":[{"name":"{username}","description":"User name"},{"name":"{programName}","description":"Programme name"}],
  "email":{"subject":"Your Aurora password has been changed","body":"<p>Hello {username},</p><p>The password for your {programName} account on Aurora has been changed.</p><p>If you did not expect this, please contact your administrator.</p><p>Regards,<br/>Team Aurora</p>"}
}' "USER / OnPasswordReset (email)"

# 5. Forgot password link (user service: forgotPassword).
#    Sends {username}, {resetToken}, {programName}, {expireTime}, {frontEndUrl}, {redirectUrl}
#    The reset page reads ?token=...
create '{
  "context":"USER","key":"OnForgotPasswordReset","title":"Forgot password link","status":"published",
  "replacementTags":[{"name":"{username}","description":"User name"},{"name":"{programName}","description":"Programme name"},{"name":"{frontEndUrl}","description":"Reset page URL"},{"name":"{resetToken}","description":"Reset token"},{"name":"{redirectUrl}","description":"Where to go after reset"},{"name":"{expireTime}","description":"How long the link is valid"}],
  "email":{"subject":"Reset your Aurora password","body":"<p>Hello {username},</p><p>We received a request to reset the password for your {programName} account on Aurora.</p><p><a href=\"{frontEndUrl}?token={resetToken}&redirectUrl={redirectUrl}\">Click here to reset your password</a></p><p>This link is valid for {expireTime}. If you did not ask for this, you can ignore this email.</p><p>Regards,<br/>Team Aurora</p>"}
}' "USER / OnForgotPasswordReset (email)"

# 6. New learner created (frontend; sent to the person who created the learner).
#    Sends {FirstName}, {UserName}, {Password}, {LearnerName}, {appUrl}
create '{
  "context":"USER","key":"onLearnerCreated","title":"Learner account created","status":"published",
  "replacementTags":[{"name":"{FirstName}","description":"Name of the person who created the learner"},{"name":"{LearnerName}","description":"Learner name"},{"name":"{UserName}","description":"Learner username"},{"name":"{Password}","description":"Learner password"},{"name":"{appUrl}","description":"App URL"}],
  "email":{"subject":"A new learner account has been created on Aurora","body":"<p>Hello {FirstName},</p><p>An Aurora account has been created for {LearnerName}.</p><p>Username: <strong>{UserName}</strong><br/>Password: <strong>{Password}</strong></p><p>The learner can sign in at <a href=\"{appUrl}\">{appUrl}</a> and should change the password after the first sign-in.</p><p>Regards,<br/>Team Aurora</p>"}
}' "USER / onLearnerCreated (email)"

# 7. New facilitator created (frontend; sent to the facilitator).
#    Sends {FirstName}, {UserName}, {Password}, {appUrl}
create '{
  "context":"USER","key":"onFacilitatorCreated","title":"Facilitator account created","status":"published",
  "replacementTags":[{"name":"{FirstName}","description":"Facilitator name"},{"name":"{UserName}","description":"Facilitator username"},{"name":"{Password}","description":"Facilitator password"},{"name":"{appUrl}","description":"App URL"}],
  "email":{"subject":"Welcome to Aurora","body":"<p>Hello {FirstName},</p><p>Your Aurora facilitator account is ready.</p><p>Username: <strong>{UserName}</strong><br/>Password: <strong>{Password}</strong></p><p>Sign in at <a href=\"{appUrl}\">{appUrl}</a> and change your password after the first sign-in.</p><p>Regards,<br/>Team Aurora</p>"}
}' "USER / onFacilitatorCreated (email)"
