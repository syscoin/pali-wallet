import React from 'react';
import { useTranslation } from 'react-i18next';

import { assertTypedDataWorkBudget } from 'utils/typedDataWorkBudget';

type Field = { name: string; type: string };
type TypedData = {
  domain?: Record<string, unknown>;
  message: Record<string, unknown>;
  primaryType: string;
  types: Record<string, Field[]>;
};

function matches(fields: Field[] | undefined, signature: string) {
  const expected = signature.split(',');
  return (
    Array.isArray(fields) &&
    fields.length === expected.length &&
    fields.every(({ name, type }, index) => {
      const [expectedType, expectedName] = expected[index].split(' ');
      return type === expectedType && name === expectedName;
    })
  );
}

export function prepareTypedDataReview(data: TypedData) {
  assertTypedDataWorkBudget(data);
  const { primaryType, types } = data;
  const fields = typeof primaryType === 'string' && types?.[primaryType];
  if (!Array.isArray(fields)) return null;
  // A familiar type name alone does not establish the meaning of an amount.
  const transfer =
    (primaryType === 'TransferWithAuthorization' ||
      primaryType === 'ReceiveWithAuthorization') &&
    matches(
      fields,
      'address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce'
    );
  const target = fields.find(
    ({ name, type }) =>
      name === (transfer ? 'to' : 'spender') && type === 'address'
  );
  const tokenPermit =
    primaryType === 'Permit' &&
    matches(
      fields,
      'address owner,address spender,uint256 value,uint256 nonce,uint256 deadline'
    );
  const allowance =
    ((primaryType === 'PermitSingle' &&
      matches(
        fields,
        'PermitDetails details,address spender,uint256 sigDeadline'
      )) ||
      (primaryType === 'PermitBatch' &&
        matches(
          fields,
          'PermitDetails[] details,address spender,uint256 sigDeadline'
        ))) &&
    matches(
      types.PermitDetails,
      'address token,uint160 amount,uint48 expiration,uint48 nonce'
    );
  return { data, target, transfer, tokenPermit, allowance };
}

function maximum(value: unknown, bits: number) {
  if (typeof value !== 'string') return false;
  try {
    // Compare the integer, independent of its spelling in the JSON request.
    return BigInt(value) === (BigInt(1) << BigInt(bits)) - BigInt(1);
  } catch {
    return false;
  }
}

export function TypedDataReview({
  review,
}: {
  review: NonNullable<ReturnType<typeof prepareTypedDataReview>>;
}) {
  const { t } = useTranslation();
  const { data, target, transfer, tokenPermit, allowance } = review;
  const { primaryType, domain, message, types } = data;

  // Follow the bounded type graph. Extra JSON properties remain in Data,
  // but cannot supply an amount, recipient or contract in this review.
  function renderValue(type: string, value: unknown): React.ReactNode {
    if (Array.isArray(value) && type.endsWith(']') && value.length) {
      const element = type.replace(/\[[0-9]*\]$/, '');
      return value.map((item, i) => (
        <div key={i} className="border-l border-gray-600 pl-2">
          <span className="text-gray-400">[{i}]</span>
          {renderValue(element, item)}
        </div>
      ));
    }
    if (Array.isArray(types[type]) && value && typeof value === 'object') {
      return (
        <dl className="space-y-2">
          {types[type].map((field) =>
            renderField(type, field, value as Record<string, unknown>)
          )}
        </dl>
      );
    }
    return (
      <bdi dir="ltr">
        {type !== 'string' && typeof value === 'string' && value !== ''
          ? value
          : JSON.stringify(value) ?? '—'}
      </bdi>
    );
  }

  function renderField(
    parent: string,
    field: Field,
    values?: Record<string, unknown>
  ) {
    const { name, type } = field;
    const value =
      values && Object.hasOwn(values, name) ? values[name] : undefined;
    const limit =
      tokenPermit && parent === primaryType && name === 'value'
        ? 256
        : allowance && parent === 'PermitDetails' && name === 'amount'
        ? 160
        : 0;
    // ERC-3009 authorizes one exact payment, even at uint256.max.
    const isAmount =
      limit > 0 || (transfer && parent === primaryType && name === 'value');
    const displayValue =
      isAmount && typeof value === 'string' ? value.trim() : value;
    const contract =
      parent === 'EIP712Domain' &&
      name === 'verifyingContract' &&
      type === 'address';
    const token = parent === 'PermitDetails' && name === 'token' && allowance;
    const label =
      field === target
        ? transfer
          ? t('transactions.recipient')
          : t('transactions.spender')
        : token || ((tokenPermit || transfer) && contract)
        ? t('assetTransfer.contract')
        : contract
        ? t('transactions.contract')
        : isAmount
        ? t('privatePayment.baseAmount')
        : null;
    return (
      <div
        key={parent + '.' + name}
        className="min-w-0 [overflow-wrap:anywhere]"
      >
        <dt className="text-xs text-gray-300">
          {label ?? (
            <>
              <bdi>{name}</bdi> · <bdi>{type}</bdi>
            </>
          )}
        </dt>
        <dd className="space-y-2 font-mono text-xs text-white whitespace-pre-wrap">
          {limit > 0 && maximum(value, limit) && (
            <strong className="block text-yellow-200">
              {t('transactions.unlimited')}
            </strong>
          )}
          {renderValue(type, displayValue)}
        </dd>
      </div>
    );
  }

  const domainFields = types.EIP712Domain ?? [];
  const verifier = domainFields.find(
    ({ name }) => name === 'verifyingContract'
  );
  const messageFields = types[primaryType];
  const value =
    tokenPermit || transfer
      ? messageFields.find(({ name }) => name === 'value')
      : undefined;
  return (
    <section
      aria-label={t('send.structuredData')}
      className="space-y-3 min-w-0 text-sm text-white"
    >
      <h2 className="font-semibold [overflow-wrap:anywhere]">
        <bdi>{primaryType}</bdi>
      </h2>
      <dl className="space-y-2">
        {target && renderField(primaryType, target, message)}
        {verifier && renderField('EIP712Domain', verifier, domain)}
        {value && renderField(primaryType, value, message)}
        {messageFields
          .filter((f) => f !== target && f !== value)
          .map((f) => renderField(primaryType, f, message))}
      </dl>
      {domainFields.some((f) => f !== verifier) && (
        <>
          <h3 className="font-medium">{t('send.signingDomain')}</h3>
          <dl className="space-y-2">
            {domainFields
              .filter((f) => f !== verifier)
              .map((f) => renderField('EIP712Domain', f, domain))}
          </dl>
        </>
      )}
    </section>
  );
}
