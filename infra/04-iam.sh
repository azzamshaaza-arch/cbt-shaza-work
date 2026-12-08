#!/usr/bin/env bash
# Creates the least-privilege IAM role for the cbt-api Lambda (safe to re-run)
aws iam create-role --role-name cbt-api-role \
  --assume-role-policy-document file://infra/iam/trust-policy.json 2>/dev/null || echo "role exists"
aws iam create-policy --policy-name cbt-api-access \
  --policy-document file://infra/iam/cbt-api-policy.json 2>/dev/null || echo "policy exists"
aws iam attach-role-policy --role-name cbt-api-role \
  --policy-arn arn:aws:iam::000000000000:policy/cbt-api-access
aws iam list-attached-role-policies --role-name cbt-api-role