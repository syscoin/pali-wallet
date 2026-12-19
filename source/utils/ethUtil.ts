import {
  APPROVAL_METHOD_SIGNATURES,
  decodeApprovalData,
} from '../shared/approval';
import { decodeAssetTransfer } from '../shared/assetTransfer';
import { IDecodedTx, ITransactionParams } from 'types/transactions';
import { defaultAbiCoder, Interface } from 'utils/ethersV6Compat';
import { retryableFetch } from 'utils/retryableFetch';
import {
  paliCompositeValidatorInterface,
  paliEcdsaValidatorInterface,
  paliEntryPointInterface,
  paliGuardianRecoveryModuleInterface,
  paliSmartAccountFactoryInterface,
  paliSmartAccountInterface,
} from 'utils/smartAccount/contracts';
import { getErc20Abi, getContractType } from 'utils/validations';

import { getMethodName } from './commonMethodSignatures';
import { pegasysABI } from './pegasys';
import { validateTransactionDataValue } from './validateTransactionDataValue';
import { wrapABI } from './wrapABI';

type DataDecoder = {
  decodeData: (data: string) => IDecodedTx;
};

const emptyDecodedTx = (): IDecodedTx => ({
  method: null,
  types: [],
  inputs: [],
  names: [],
});

const createDataDecoder = (abi: any): DataDecoder => {
  const iface = new Interface(
    typeof abi === 'string' ? JSON.parse(abi) : abi || []
  );

  return {
    decodeData: (data: string): IDecodedTx => {
      try {
        const parsed = iface.parseTransaction({ data });
        return parsed ? parsedTransactionToDecodedTx(parsed) : emptyDecodedTx();
      } catch {
        return emptyDecodedTx();
      }
    },
  };
};

// Create a cached instance of the decoder
let erc20DecoderInstance: DataDecoder | null = null;

export const erc20DataDecoder = async (controller?: any) => {
  if (!erc20DecoderInstance) {
    const abi = await getErc20Abi(controller);
    erc20DecoderInstance = createDataDecoder(abi);
  }
  return erc20DecoderInstance;
};

const knownTransactionDataDecoder = createDataDecoder([
  'function safeTransferFrom(address from,address to,uint256 id,uint256 amount,bytes data)',
  'function safeBatchTransferFrom(address from,address to,uint256[] ids,uint256[] amounts,bytes data)',
  'function mintBatch(address to,uint256[] ids,uint256[] amounts,bytes data)',
]);

/** Contract probing stays with the host; calldata decoding is shared with native. */
export const detectApprovalType = async (
  data: string,
  contractAddress: string,
  web3Provider: any,
  controller?: any
) => {
  const decoded = decodeApprovalData(data);
  if (!decoded.isApproval) return decoded;
  const contractType = await getContractType(
    contractAddress,
    web3Provider,
    controller
  ).catch(() => undefined);
  return decodeApprovalData(data, contractType?.type);
};

// Fetch function signature from 4byte.directory
export const fetchFunctionSignature = async (
  methodId: string
): Promise<string | null> => {
  try {
    const response = await retryableFetch(
      `https://www.4byte.directory/api/v1/signatures/?hex_signature=${methodId}`
    );
    const data = await response.json();
    if (data.results && data.results.length > 0) {
      return data.results[0].text_signature;
    }
  } catch (error) {
    console.error('Failed to fetch function signature:', error);
  }
  return null;
};

const normalizeBytesValue = (value: unknown): string =>
  typeof value === 'string' && value.length > 0 ? value : '0x';

const normalizeDecodedValue = (value: any): any => {
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(normalizeDecodedValue);
  if (value && typeof value === 'object') {
    if (value._isBigNumber) return value.toString();
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        normalizeDecodedValue(entry),
      ])
    );
  }
  return value;
};

const getParsedArg = (args: any, key: string, index: number) =>
  normalizeDecodedValue(args?.[key] ?? args?.[index]);

const parsedTransactionToDecodedTx = (parsed: any): IDecodedTx => {
  const fragment = parsed.functionFragment ?? parsed.fragment;

  return {
    method: parsed.name,
    types: fragment.inputs.map((input: any) => input.type),
    inputs: fragment.inputs.map((input: any, index: number) =>
      getParsedArg(parsed.args, input.name, index)
    ),
    names: fragment.inputs.map((input: any) => input.name),
  };
};

const decodeERC7579ExecutionPayload = (
  method: string,
  mode: string,
  executionCalldata: string
): IDecodedTx | null => {
  const callType = mode.slice(0, 4).toLowerCase();
  if (callType === '0x00') {
    if (executionCalldata.length < 106) {
      return null;
    }
    const target = `0x${executionCalldata.slice(2, 42)}`;
    const [value] = defaultAbiCoder.decode(
      ['uint256'],
      `0x${executionCalldata.slice(42, 106)}`
    );
    const data = normalizeBytesValue(`0x${executionCalldata.slice(106)}`);

    return {
      method,
      types: ['bytes32', 'address', 'uint256', 'bytes'],
      inputs: [mode, target, normalizeDecodedValue(value), data],
      names: ['mode', 'target', 'value', 'data'],
    };
  }

  if (callType !== '0x01') {
    return {
      method,
      types: ['bytes32', 'bytes'],
      inputs: [mode, executionCalldata],
      names: ['mode', 'executionCalldata'],
    };
  }

  const [executions] = defaultAbiCoder.decode(
    ['tuple(address target,uint256 value,bytes callData)[]'],
    executionCalldata
  ) as unknown as [any[]];

  return executions.reduce<IDecodedTx>(
    (decoded, execution: any, index) => {
      decoded.types.push('address', 'uint256', 'bytes');
      decoded.inputs.push(
        getParsedArg(execution, 'target', 0),
        getParsedArg(execution, 'value', 1),
        normalizeBytesValue(getParsedArg(execution, 'callData', 2))
      );
      decoded.names.push(
        `execution${index + 1}Target`,
        `execution${index + 1}Value`,
        `execution${index + 1}Data`
      );

      return decoded;
    },
    {
      method,
      inputs: [mode, normalizeDecodedValue(executions.length)],
      names: ['mode', 'executionCount'],
      types: ['bytes32', 'uint256'],
    }
  );
};

export const decodeSmartAccountTransactionData = (data: string) => {
  for (const smartAccountInterface of [
    paliEntryPointInterface,
    paliSmartAccountInterface,
    paliSmartAccountFactoryInterface,
    paliEcdsaValidatorInterface,
    paliCompositeValidatorInterface,
    paliGuardianRecoveryModuleInterface,
  ]) {
    try {
      const parsed = smartAccountInterface.parseTransaction({ data });

      if (parsed.name === 'handleOps') {
        const userOperations = getParsedArg(parsed.args, 'ops', 0) || [];
        return {
          method: parsed.name,
          types: ['uint256', 'address', 'address'],
          inputs: [
            userOperations.length,
            getParsedArg(userOperations[0], 'sender', 0),
            getParsedArg(parsed.args, 'beneficiary', 1),
          ],
          names: ['operationCount', 'firstSender', 'beneficiary'],
        };
      }

      if (parsed.name === 'execute') {
        return decodeERC7579ExecutionPayload(
          parsed.name,
          getParsedArg(parsed.args, 'mode', 0),
          getParsedArg(parsed.args, 'executionCalldata', 1)
        );
      }

      if (parsed.name === 'executeFromExecutor') {
        return decodeERC7579ExecutionPayload(
          parsed.name,
          getParsedArg(parsed.args, 'mode', 0),
          getParsedArg(parsed.args, 'executionCalldata', 1)
        );
      }

      return parsedTransactionToDecodedTx(parsed);
    } catch {
      // Try the next smart-account ABI before falling through to generic decoding.
    }
  }

  return null;
};

export const decodeTransactionData = async (
  params: ITransactionParams,
  web3Provider?: any,
  controller?: any
) => {
  const zeroAddress = '0x0000000000000000000000000000000000000000';
  try {
    const { data } = params;
    const normalizedData = typeof data === 'string' ? data.toLowerCase() : data;
    const dataValidation = Boolean(
      data &&
        String(data).length > 0 &&
        normalizedData !== '0x' &&
        normalizedData !== '0x0'
    );

    // Creation is identified by the absent destination, not a compiler prefix.
    // Initcode is not function calldata and must not enter approval decoding.
    if (dataValidation && !params.to) {
      return {
        method: 'Contract Deployment',
        types: [],
        inputs: [],
        names: [],
      };
    }

    // Validate the Data as same as in the SendTransaction Component. If we let the data come as normal string will break all the decode Validation,
    // so we need to transform it on Bytes32.
    const validatedData = dataValidation
      ? validateTransactionDataValue(data)
      : null; //Data might as well be null or undefined in which case the validateTransactionDataValue will fail

    //Try to decode if address is contract and have Data
    if (dataValidation && web3Provider) {
      // First check if it's an approval transaction
      const approvalInfo = await detectApprovalType(
        validatedData,
        params.to,
        web3Provider,
        controller
      );
      if (approvalInfo.isApproval) {
        return {
          method: approvalInfo.method,
          types:
            approvalInfo.approvalType === 'erc20-amount' ||
            approvalInfo.approvalType === 'erc721-single'
              ? ['address', 'uint256']
              : ['address', 'bool'],
          inputs:
            approvalInfo.approvalType === 'erc20-amount'
              ? [
                  approvalInfo.decodedData.spender,
                  normalizeDecodedValue(approvalInfo.decodedData.amount),
                ]
              : approvalInfo.approvalType === 'erc721-single'
              ? [
                  approvalInfo.decodedData.to,
                  normalizeDecodedValue(approvalInfo.decodedData.tokenId),
                ]
              : [
                  approvalInfo.decodedData.operator,
                  approvalInfo.decodedData.approved,
                ],
          names:
            approvalInfo.approvalType === 'erc20-amount'
              ? ['spender', 'amount']
              : approvalInfo.approvalType === 'erc721-single'
              ? ['to', 'tokenId']
              : ['operator', 'approved'],
          approvalType: approvalInfo.approvalType,
          tokenStandard: approvalInfo.tokenStandard,
          standardVerified: approvalInfo.standardVerified,
        };
      }

      // Do not let the permissive fallback ABI decoder turn a rejected
      // permission call back into a reassuring approval summary.
      if (
        Object.values(APPROVAL_METHOD_SIGNATURES).some(
          (selector) => selector === validatedData.slice(0, 10).toLowerCase()
        )
      ) {
        return {
          method: 'Contract Interaction',
          types: [],
          inputs: [],
          names: [],
        };
      }

      const transfer = decodeAssetTransfer(validatedData, params.to);
      if (transfer) return transfer.decoded;

      // Continue with existing decoding logic
      const decoder = await erc20DataDecoder(controller);
      let decoderValue = decoder.decodeData(validatedData); //First checking if method is defined on erc20ABI
      if (decoderValue.method !== null) return decoderValue;
      const decoderWrapInstance = createDataDecoder(wrapABI);
      decoderValue = decoderWrapInstance.decodeData(validatedData);
      if (decoderValue.method !== null) return decoderValue;
      const decoderInstance = createDataDecoder(pegasysABI);
      decoderValue = decoderInstance.decodeData(validatedData);
      if (decoderValue.method !== null) return decoderValue;
      const smartAccountDecoderValue =
        decodeSmartAccountTransactionData(validatedData);
      if (smartAccountDecoderValue) return smartAccountDecoderValue;
      decoderValue = knownTransactionDataDecoder.decodeData(validatedData);
      if (decoderValue.method !== null) return decoderValue;
      if (decoderValue.method === null) {
        const methodId = data.slice(0, 10); // Get first 4 bytes (0x + 8 chars)
        const knownMethodName = getMethodName(methodId);
        if (knownMethodName) {
          decoderValue.method = knownMethodName;
          return decoderValue;
        }

        // Try to fetch function signature from 4byte.directory
        const signature = await fetchFunctionSignature(methodId);
        if (signature) {
          decoderValue.method = signature;
        } else {
          decoderValue.method = 'Contract Interaction';
        }
      }
      return decoderValue;
    }

    // Return Send Method when there is a destination and no calldata.
    if (!dataValidation && params?.to && params?.to !== zeroAddress) {
      const emptyDecoderObject = {
        method: 'Send',
        types: [],
        inputs: [],
        names: [],
      };
      return emptyDecoderObject;
    }

    // Return Contract Interaction when calldata is absent and the tx is not a
    // normal transfer shape.
    if (!dataValidation) {
      const emptyDecoderObject = {
        method: 'Contract Interaction',
        types: [],
        inputs: [],
        names: [],
      };
      return emptyDecoderObject;
    }

    // Handle explicit zero address (burning)
    if (params?.to === zeroAddress) {
      return {
        method: 'Burn',
        types: [],
        inputs: [],
        names: [],
      };
    }

    return;
  } catch (error) {
    return;
  }
};
