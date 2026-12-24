import { Readable } from "node:stream"
import { pathToFileURL } from "node:url"

import { parseConfig, requireFullAppConfig } from "../config.js"
import {
  doclingRuntimeVersions,
  projectKnowledgeProcessingConfig,
} from "../modules/knowledge-processing/config.js"
import { DOCLING_HYBRID_MAX_TOKENS } from "../modules/knowledge-processing/docling-hybrid.js"
import {
  DoclingServeClient,
  extractDoclingArchive,
  readExtractedDoclingArchive,
} from "../modules/knowledge-processing/docling.js"
import { isKnowledgeProcessingError } from "../modules/knowledge-processing/errors.js"

const rapidOcrProbePng = Buffer.from(
  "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AABHEQgBAAAAwFEEQgAAAABwFIEQAAAAABxFIAQAAAAARxEIAQAAAMBRBEIAAAAAcBSBEAAAAAAcRSAEAAAAAEcRCAEAAADAUQRCAAAAAHAUgRAAAAAAHEUgDHH44Yd7+++/v9/0/83otdde84YOHeodf/zxXjMc68033+ydeuqp3u677+69++679T4k5Oz555/3Hn30Ub/p/wEAAFAfBMIQP//5z71FFlnEb/r/ZjJ//nyvS5cuxeNXu+6667xGdtxxxwWO99JLL633ISFH8+bN85ZYYoni673UUkt5H374YS77+uSTT7zddtvNmzx5ci7bBwAAaHYEwhYLhPLHP/4xELCWXXZZb86cOV6jevXVVwPHu+OOO1a9rfvuu8+7/fbbU7Uvvvgi9v4eeeQRv2ezkZp6XOP473//63366aep2o8//pj4NRo0aFDg9VY7++yzvay99957XqdOnfztL7nkkt6NN95Y8T7/+9//Uj8n1TS9FgAAAPVAIGzBQPjtt996m222WeCEW0MxG5lCYOFYF1988ap7jH75y1+WhI2kbdasWbH39+c//zn1/rJu9957b6xjX7BgQep9vfLKK4lenw8++MC/QGFv5xe/+IX31VdfeVnac889A/tYdNFFvWHDhvmhr9zx1eM102sBAABQDwTCFgyE8sYbb3grrLBC4KTznnvu8RrVrbfeGjjWa665pqrtEAhrGwiT9Kbaw4PbtWvnB8HCn8855xwvS59//rm36667lhxznz59vO+++y70PgRCAADgGgJhiwZCGTNmTOBEeOONN6750DT1IJ177rkV21lnneUttthixWNVD2ec+6m9/vrrmQbCJEVt7B7CO++8s1gsxW5XX3114LaXX3555G2HDx8euO1dd90VeVsFqXr0EK644oqJ3gtvvvlmYO7gFVdc4Y0YMSKwvY8++sjLkoa02kOo1TSvMCwUEggBAIBrCIQtHAg1NK5bt26BE2FV86wlzdvKe7idehfDAuG2227rvfXWW2Xbs88+6w8lLNxngw02SPT47ED48ccfR9525syZgdu+8MILkbdVb655WxVHifLQQw9VFQg1tDjp/Mo99tijuJ9NNtnES0LDlgv3XXPNNb3vv//e+/LLL72VV165+Pf9+/f38nDBBRcELjio9erVyz8G02effVasMJy06YKLuX199uLeV/sFAACoBwJhCwdCUUl/80R43XXXraoQSDMGwl122aXi8dm9dlqqw5VAWI2DDz44EKjiUpg0j3H06NHFfzvvvPOKf69wPnHixFyO/e677/YrmprHsffee3s//PBDJtu3e2rvuOOOTLYLAACQJwJhiwdC0VqKWczPa8VAqKGDcUNaGNcC4dZbb13czzHHHBPrPhoGar4uW2yxRWDosoZurrPOOsV/b9++vbdw4cJcjn/ChAkloVA9dFlcJCEQAgCAZtQygXDGjBmplxsotOWWW654sqj/z2q706dPr/g4LrzwwqqHrEW1nXfeOXAC3LZt20y3r2OOoiAzbdq0XJvK9lcTCBU6zDlta6yxRtkKlHEC4RlnnBE513HgwIGB26rAStRt+/btG3u7hx12WOpAqOIwGkKr57Lcc2AWgfnb3/6WuNqnegCfeeaZ0OVCzMew3377eXlRKNQyFIV9/eY3v/GHz6ZFIAQAAM2oZQLhKaeckntPVNqm4haV6ES43seZtOV58m4vaF7pxD1JILR7L0844YTEx9TMy06UK0AUtuzHN998E5hvGWc+qgrnmNtVeI2i4ZvmbTXvLy/jxo3zH0v37t29r7/+OpNtEggBAEAzIhASCGsaCNVjqOqSPXv29ANGEurJ0VIa6j3TMMmwnqwkgXCvvfYKPI5q5q61SiA0H0dU9VAteG/uZ8qUKWW3OXny5EAP7Oqrr162eIpC6Kqrrlq8vea+qucwLxpqnOXahwRCAADQjAiEBMKaBULNXTQDwpVXXpmod1AL1hfuu/nmm4feLm4gVBBYeumli7dVpcv//Oc/XjXLalQ7hPiggw4KPI8XX3xxJkOT58+fn/hxHHLIIcXj6Nq1a6y5inPmzInc3ttvv+2tssoqxduqN05LZFRy//33B/ahRexVCbYZEAgBAEAzatlAqPlN9Z5DeMkllyQeMqqgonlcUe3kk08u6dUqd/tq2uDBgwP70OMod/u4vSxz584NzN1SxdO46yLq9TSPSdVB0wRCVYA0t3fEEUd4tfaXv/wlcAzmeorVUnCuxlZbbVU8DoXDSsM/Fc6jCrG8//77gSIxavp8VvtZVo/liy++6DU6AiEAAGhGLRsIk1aLzKPK6KxZsxIHwkp0YlztiXYcGoa59tprF7f/k5/8JHQ+WbWOPvrokgXX4+jYsWPxPho2qvXr0gTCffbZJ3AckyZN8po9EF577bX+MEvNxVPPZRLmWoDDhg0LvY15MULDP6OGBHfu3DnwuPQ6JOl91W179OgR2IaOL81nuhYIhAAAoBkRCJssEEqHDh0CJ+bVDHWM8vTTTweOWfP2svTuu+8GegnjLA3x1FNPlVTnjBInECrgmkNXtUh60uqiJs2FrPWQUS3lYBfIMdeb/NnPfubNnj071vFrXp95HDfddFPFgkfbbrttaM+gvTi7XmsFpauuuipR09qE5pDeQm/9448/7tWS1i7s0qVLsZWrFEwgBAAAzYhA2ISBUEsQ5LXunN2Dd8MNN3hZM+eraeihgkQ5vXv3DvRYlgs6cQKhgpf5GFVQJe0wTXN7tWgKyWbPoJ6Xwr8p7GouXlwKOea2p06dGno7rR9YuI3CrElLVmgIsLmddu3aeX//+9+rfox6ncze6kLAVPgNo30dddRRsVrcHmHNe43bk0wgBAAAzYhA2ISBUHPxzAIrWfXiff/994HHrrlbSSuBxvHEE0+UzFGM8s9//jOw1MHhhx9edttxAuEmm2xSvI22HbcnrRED4fDhwwPPzzLLLOMXf0lCPY7mts11HU3me8McqqxqouaQUzWtV6j3v12IJkkbP36836Nsh0I1DV+1e8ZVuTbutjUfMg4CIQAAaHUEwiYMhPbJrwLByy+/nHqbt9xyS+B4jznmGC8PGp5pFh1RQZMoffr0CfR8vfPOO6kCoRayNx9jt27dUj8eDd/UvpI2O+joWOLeV49D4di8v6p6RvXuxS3Yo21ELVxv7mvkyJH+36ugUJs2bQL/pqUjCnMY0wbCQuBef/31A/+mIbF2lVMCIQAAQHIEwiYNhI899lhg2yqSkjakmfO/FDK17lwaKvyioYRhbeDAgYF9PfnkkyW30XID5lBIPcawbZlDTisFwmOPPTbwvI0aNcqrl2qLyugxa9kN8776s/6+GkceeWRxO9tss03obWbOnBk5TNmsprvBBhv4S05kTb2Wej0L+xkxYkTJbQiEAAAAyREImzQQitaLM0PVSy+9lKp4hnmse+yxR+rjGzduXNW9Q0lar169YgVChV57bbwsK6jWIhCq18zukdOcuG+//bbq49h5552L2+rXr1/obRQAzX2a7zUtHaIg+etf/9pbuHChlxctc6E5rnrfJy2kpKHH5vEzZBQAAOD/EQibOBDec889ge3vuOOOVW/LLBiiNmXKlJYLhHL22WcH7qsCPc0QCBVcDzjggMDtNV9w7NixqY+jffv2xW3q+Qlz6aWXBvat5SVM8+fP93744QevFqLmODZaINRc1TjDf9XbDwAAUC8EwiYOhOrxUvl/cx8qEJLUww8/HNiGenqy0IiBUL1Zv/3tb4u3UXGeJGsQKkiceuqpmbTtt98+8DiOOOKI0NuddNJJXtu2bUMfd9x9RYW17777LlCg6Lbbbgu9nTnEV0E0TS+figqdeOKJsdZKVAVVhXYtN/H1119Xvd96BMK4LapqKgAAQC0QCJs4EIrm2ZlVJhWI7N6bcjT0btNNNw0c5zPPPJPJsanQTVbhqVwbPXp0oiqjH3zwgbfaaqsVb/erX/3K+/jjj2M9JhV+qUXIzbpFVYu136Mvvvhi6O322muvwDzBOGsb2sNYVcVWBWcK21EPaSXmvEEVkql2aCyBEAAAIByBsMkDoV2JU01/jkvVIs377rnnnl4zixMI5dFHHw08bntdPVcC4YMPPlgyd3T//fcvaeZnQktMFP7+d7/7XaD3T4vaa91IrRc4ZsyYkv2ZvbNbbrllxR5wLX1SuL2KHlWLIaMAAADhCIQtEAi17IFZLEVNS0hU8u9//ztwwr3UUktVXamy2QKhHHjggcXbqpc1zrzJ008/PTQwpW3qgVthhRVCw1yXLl1Sb1+9c2HSLByvtuyyywaG46q3tdz6mJdddlnx3xdbbLFAhVjbv/71r5IhtdWiqAwAAEA4AmELBMKw+Xo6Ua9UtdIu0z9s2DCv2SUJhArEyy23XGDpBoWaWtKwWs3PC5sj2L1799wLjgwYMCBVIFSINQ0ePLj4b5qbqGIzJi00bw5x1hzBKOptNPd19dVXV/04CYQAAACOBULNc1LPSjXNXPtO/1/tdjbaaKOaBUI55JBDSp6DqGUArrzyysBtdawqMOJSIAyrOlqLAh/qhb344otL5m4WQpSGXGY1j7OSCy64IHFvo7le5UorrRTY3rRp0wKPR9VJbeYaiuWGKJuFbNRmzJhR9eMkEAIAADgWCBux5R0Iv/jiC2+dddYJ7FNrzNnDBadPn+4PDzVDr07k86R17KoN1lFt4sSJqQOhismYz0XUwuxpaP7ehAkT/N649dZbL/S9oWIrp512mjdnzhyv0ZnLZahn02Y+xp122qnk388888xAxdKoQjFbb7118XbqyU269qCJQAgAABCOQNhCgVC0YLhOss39quewcDKt+YYdOnQI/Hucao9pXXfddZk/n3fffXfqQCh9+/YNbDfOcgiVhqJqjcg//elPfhEVVccs9zjWXHNNfxmGtNVWtTRDLWgZiMKx6/m2aeix2eOp95z9HjUfv5ahsGmJiZ/+9KfF2+y6666pjplACAAA4FggdHHIaIGCkgp2mPvu37+/f5Jtr1vYo0ePmsyba+RAqEBibleFY+LQ8hVa9kNz3RSCVKHT3H+tWy2CvQwZMqS4TxWRsWnuqnlc119/fUn1UHPO5FlnnVWyDYVbcxta4y8NAiEAAIBjgfCFF15wqqiMbcSIESWBYfXVVw/8ea211oq9/l7WgXDttddOHLDVk5ZHINSQTvMiQNT9FJxV6VJz/8xiNI3SahUIBw0aVNxn+/btQ2+z2WabFW+jaq7l1jUMq0ZqDitVe+qpp1IdM4EQAAAgHIGwRQOhDB06NDI8tGnTxnvttddqdix2INSQyqTU05RHIBRzofr1118/8najR4+uGMxU4dX8c+fOnb2rrroq86Y5h3kHQi0wr0I7N998c/HvjjvuuOI+11133dD7qdevcBstiWL3QpsXLPR8aQ3DqAXpl1566chlM+IiEAIAAIQjELZwIJQTTjghNLTcfvvtNT2ORg+ECsjmcONyNJ+tcFstwK4F1o899lg/LGr+oeZrmsdZrpJmGs8//3wugXDmzJl+9VHNf9Tj07b1Pio46qijivtUT2AY9dCbx/biiy8G/l1VVKN69BX+zHmwSV7HNIEwbOj0NddcE7jfpEmTIvehYa3mbe+4447Uxw0AAJC3lgmEn3zyiV/Ov9DSLKGQVSD84YcfAsdkF9fIm3p3zPBitnbt2qUehtcqgVBzK83tqrplOaoEOmrUKD/E6DUO0yyBUAVw9DyqN1kB0AzGZjMDoeajFv5+++23D92uwpUqpxZud/755wf+XZ9Ps7rrRRddVPw3VY81963exLwDoT6bmk+r+Y0mAiEAAGh1LRMIs5RVIKynN99809twww3LDm1UFUf1BNknwa4FwqlTpwa2e9BBB3lpNXogvO2222IXwFGVVHM9QXO9S4WoONVbFTZt2223XfHf99lnn+Lfq2Kquf9XX33VyzMQzps3z+8VDqswSyAEAACtjkDYgoFQJ/srrLBCyUn9SSed5M/Hsk/4VeBDvYkuBkLNXVMYMbd74YUXemmZ21PhFQ2zzLrtvffeVQdCDRkuFwJVNEfBWLf78ssvA/fdd999i7fTQvVx5lvqfWevN6jgp4sS6pE9++yzi3+voj3mc5eFqEA4e/bsQLEiu+eQQAgAAFodgbCFAuHnn3/uHXnkkSUn9xq699xzz/m3mTFjhl8IJKwCaTUhrVkCoYZ4qpdLIUUhZ+TIkf68P/u50Lp5WSwOH6fnLeuWJBBOmzYtcF9VWd1iiy28AQMGePfff3/ZIde77bZb8X6HHXZY5O3efvvtwD7sdRI1zFvDdU3vv/++t+iiixbvc/TRR3t5BcKXX345MKw1rHeYQAgAAFodgbBFAuG9997rrwlnhwQt1/DOO+8EbqveQLPsv9l69+7tzZ07t+UCoYJLnFBVLuC0UiD89NNP/WCnaqBah/Grr76KfV9zSYmBAweWvW1hqZMVV1zRu+GGGxK/xg8++KCXRyDs06ePf0zm3+m989JLLwXuRyAEAACtjkDY5IFQi4BrQfSwgKDelaieHs0bPO+88/whe/b9VOFRhTzspQCaORDqtpUClQrwJAlG5Zjb3WabbbxHH30083bZZZdVHQjTMJfo0BzUciZMmOD3xIVV8AzTq1ev4rYV2NIuNxEVCO2mpUbUo2kjEAIAgFZHIGzSQKhCGMccc0xgQfVC0zC4O++8M/YSA926dQs9Se7YsaM3bty42CfzjRwIFfTMqpaFtvzyy/sLp993331elhq9qEy1vvnmG39YbWGfmq+aFfVcF5a5UOvXr19m254yZUpkGNQcxqgKwARCAADQ6giETRYIVQTjiCOO8JZYYonQk9uDDz448fIWCnxXXHFFSSGaQlO10ltvvTVVMLQDoXrjkhZR2XHHHasOhKK5g1rQXf9VD5uGxuZVYbVVA6FdkVXrCWblpptuymW4aLn1ONUjac9jNBEIAQBAqyMQNkEg1ELnmiOoOV+LLbZY6Iltp06dvMceeyzVft577z2/amRUT8pGG23khykdT9pAmEXLcmH6rLVqIDQXpVfTe6awzIkK1aRp5pqZ6s1V2Iy67RtvvBH7mDWH1ixUo6Y/DxkyJDAsWkNb7WG5gwYNKqlAGzWE9/e//33gtmeccUaiIcDqfQUAAKg1AmEDB0ItfK4TUi0iHxWKNJ9LFROznO/35JNPet27d4/c5xprrOEvE6CKkHG5HAi15EKHDh0yb/b7Is9AqOGcWrzeDFYqYlRgL92Rd+vZs2ei4998882L911ppZX8Sqo2FVSq5WOwW9gcRgAAgLwRCBsoEKqAhnoKVLlx7bXXLnvyqOBzySWXlKztliVVnzQXD7ebhq0ecMAB3sSJEysOvbQD4bLLLuu1adMmUVOxm2YMhLVqWQRCbUNhU/PqNJxS1Wg1xzRs/uXxxx/fNIFwzJgx/v223HLLyGVFCIQAAMBFBMIGCoT2fKWwpp4Ole/PqvpiHI888khk4ZlCGzx4cEMXlam1Zg2E6h2Osy8NUda6l80SCFVt9/TTTy/7uSEQAgAAFxEIGygQqmhL165dS05+VexFC84//fTTXj1pzlr//v1LeovUe1eYSxbF5UCoYjhp59eFtbFjx2YeCDU/1Hz/203DX9UzqCGkpn/84x9+wZ5atYceesjL2h133OGde+65dWv2cwoAAFALBMIGm0Oo0KXCMcstt5w/HFPVPRut2MTHH3/sr1NYGNY6evToivdRMRpz/puGxiY1fvz4wDYUQpohEDZbURlV9xw1apQfUoYNG+ZvV1Vo9ZrlOUQZAAAAtUcgDDF8+HDv1FNP9Zv+v9Z0ot8MJ97q0Zw8eXJuSzdUQ70sn376qd++/PLLuh1H4f2jpiG+ea1Fae7n8ccfz2U/AAAAaF0EQgAAAABwFIEQAAAAABxFIAQAAAAARxEIAQAAAMBRBEIAAAAAcBSBEAAAAAAcRSAEAAAAAEcRCAEAAADAUQRCAAAAAHAUgRAAAAAAHEUgBAAAAABHEQgBAAAAwFEEQgAAAABwFIEQAAAAABxFIAQAAAAARxEIAQAAAMBRBEIAAAAAcBSBEAAAAAAcRSAEAAAAAEcRCAEAAADAUQRCAAAAAHAUgRAAAAAAHEUgBAAAAABHEQgBAAAAwFEEQgAAAABwFIEQAAAAABxFIAQAAAAARxEIAQAAAMBRBEIAAAAAcBSBEAAAAAAcRSAEAAAAAEcRCAEAAADAUQRCAAAAAHAUgRAAAAAAHEUgBAAAAABHEQgBAAAAwFEEQgAAAABwFIEQAAAAABxFIAQAAAAARxEIAQAAAMBRBEIAAAAAcBSBEAAAAAAcRSAEAAAAAEcRCAEAAADAUQRCAAAAAHAUgRAAAAAAHEUgBAAAAABHEQgBAAAAwFEEQgAAAABwFIEQAAAAABxFIAQAAAAARxEIAQAAAMBRBEIAAAAAcBSBEAAAAAAcRSAEAAAAAEcRCAEAAADAUQRCAAAAAHAUgRAAAAAAHEUgBAAAAABHEQgBAAAAwFEEQgAAAABwFIEQAAAAABxFIAQAAAAARxEIAQAAAMBRBEIAAAAAcBSBEAAAAAAcRSAEAAAAAEcRCAEAAADAUQRCAAAAAPDc9H8Iw90wf26FIAAAAABJRU5ErkJggg==",
  "base64",
)

type FullProbeClient = Pick<
  DoclingServeClient,
  | "verifyContract"
  | "submitConversion"
  | "waitForSuccess"
  | "getConversionResult"
  | "verifyHybridChunker"
>

export type FullInstallationProbeStage =
  | "contract"
  | "ocr_submit"
  | "ocr_poll"
  | "ocr_result"
  | "ocr_verify"
  | "hybrid_chunker"

const probeStages: ReadonlySet<string> = new Set([
  "contract",
  "ocr_submit",
  "ocr_poll",
  "ocr_result",
  "ocr_verify",
  "hybrid_chunker",
])

export class FullInstallationProbeError extends Error {
  readonly stage: FullInstallationProbeStage | "unknown"
  readonly code: string

  constructor(
    stage: FullInstallationProbeStage | "unknown",
    code: string,
    message: string,
    options: { cause?: unknown } = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = "FullInstallationProbeError"
    this.stage = probeStages.has(stage) ? stage : "unknown"
    this.code = sanitizeProbeCode(code, this.stage)
  }
}

export function formatFullProbeFailure(error: unknown): string {
  const failure = toFullInstallationProbeError("unknown", error)
  const causeTag = probeCauseTag(error)
  return `Full release probe failed: stage=${failure.stage} code=${failure.code}${causeTag ? ` cause=${causeTag}` : ""}`
}

export async function runFullInstallationProbe(
  client: FullProbeClient,
  tokenizer: string,
  maxTokens: number,
  options: { onProgress?: (message: string) => void } = {},
): Promise<void> {
  const runStage = async <T>(
    stage: FullInstallationProbeStage,
    run: () => Promise<T>,
  ): Promise<T> => {
    options.onProgress?.(`Full release probe stage started: ${stage}`)
    try {
      return await run()
    } catch (error) {
      throw toFullInstallationProbeError(stage, error)
    }
  }

  await runStage("contract", () => client.verifyContract())
  const submitted = await runStage("ocr_submit", () =>
    client.submitConversion(
      {
        filename: "linksense-rapidocr-zh-en.png",
        contentType: "image/png",
        openStream: async () => Readable.from(rapidOcrProbePng),
      },
      // Allow generous cold-start model loading on first installation.
      { documentTimeoutSeconds: 480, ocrEnabled: true },
    ),
  )
  await runStage("ocr_poll", () =>
    client.waitForSuccess({
      taskId: submitted.task_id,
      deadlineEpochMs: Date.now() + 540_000,
    }),
  )
  const result = await runStage("ocr_result", () =>
    client.getConversionResult(submitted.task_id),
  )
  let projectedText: string
  try {
    if (result.kind === "direct") {
      projectedText = [
        result.result.document.md_content ?? "",
        JSON.stringify(result.result.document.json_content),
      ].join("\n")
    } else {
      const extracted = await extractDoclingArchive(result.stream)
      try {
        const archive = await readExtractedDoclingArchive(extracted)
        projectedText = `${archive.markdown}\n${JSON.stringify(archive.json)}`
      } finally {
        await extracted.cleanup()
      }
    }
  } catch (error) {
    throw toFullInstallationProbeError("ocr_result", error)
  }
  if (!/linksense/iu.test(projectedText) || !/[\u3400-\u9fff]/u.test(projectedText)) {
    throw new FullInstallationProbeError(
      "ocr_verify",
      "PROBE_OCR_TEXT_MISMATCH",
      "RapidOCR did not preserve the English and Chinese probe text",
    )
  }
  await runStage("hybrid_chunker", () =>
    client.verifyHybridChunker({
      tokenizer,
      maxTokens,
      // Cold tokenizer initialization on first run can take over a minute.
      taskTimeoutMs: 120_000,
      document: {
        filename: "linksense-hybrid-table.json",
        json: hybridTableDocument(),
      },
    }),
  )
}

function toFullInstallationProbeError(
  stage: FullInstallationProbeStage | "unknown",
  error: unknown,
): FullInstallationProbeError {
  if (error instanceof FullInstallationProbeError) return error
  const code = probeFailureCode(stage, error)
  const message = error instanceof Error ? error.message : code
  return new FullInstallationProbeError(stage, code, message, { cause: error })
}

function sanitizeProbeCode(
  code: string,
  stage: FullInstallationProbeStage | "unknown",
): string {
  const upper = code.toUpperCase().replace(/[^A-Z0-9_]/gu, "_")
  if (/^[A-Z0-9_]{1,64}$/u.test(upper)) return upper
  return `PROBE_${stage.toUpperCase()}_FAILED`
}

function probeFailureCode(
  stage: FullInstallationProbeStage | "unknown",
  error: unknown,
): string {
  let current: unknown = error
  const seen = new Set<unknown>()
  for (let depth = 0; depth < 8 && current !== undefined && current !== null; depth += 1) {
    if (seen.has(current)) break
    seen.add(current)
    if (isKnowledgeProcessingError(current)) return current.code
    current = typeof current === "object" ? (current as { cause?: unknown }).cause : undefined
  }
  return `PROBE_${stage.toUpperCase()}_FAILED`
}

function probeCauseTag(error: unknown): string | undefined {
  let current: unknown = error instanceof FullInstallationProbeError ? error.cause : error
  const seen = new Set<unknown>()
  for (let depth = 0; depth < 8 && current !== undefined && current !== null; depth += 1) {
    if (seen.has(current)) break
    seen.add(current)
    if (typeof current === "object") {
      const node = current as { name?: unknown; code?: unknown; cause?: unknown }
      if (
        typeof node.code === "string" &&
        /^[A-Z][A-Z0-9_]{1,63}$/u.test(node.code) &&
        !isKnowledgeProcessingError(current)
      ) {
        return node.code
      }
      if (
        node instanceof Error &&
        node.name !== "Error" &&
        node.name !== "KnowledgeProcessingError" &&
        node.name !== "FullInstallationProbeError" &&
        /^[A-Z][A-Za-z0-9]{1,40}$/u.test(node.name)
      ) {
        return node.name
      }
      current = node.cause
    } else {
      return undefined
    }
  }
  return undefined
}

function hybridTableDocument(): Buffer {
  const heading = "A heading with enough context for the table chunk token budget"
  // A large table cell near the token limit must fit together with the heading.
  const cellText = "sample ".repeat(DOCLING_HYBRID_MAX_TOKENS).trimEnd()
  return Buffer.from(JSON.stringify({
    schema_name: "DoclingDocument",
    version: doclingRuntimeVersions.documentSchema,
    name: "linksense-hybrid-table",
    body: {
      self_ref: "#/body",
      children: [{ $ref: "#/texts/0" }, { $ref: "#/tables/0" }],
    },
    texts: [
      {
        self_ref: "#/texts/0",
        parent: { $ref: "#/body" },
        label: "section_header",
        orig: heading,
        text: heading,
        level: 1,
      },
    ],
    tables: [
      {
        self_ref: "#/tables/0",
        parent: { $ref: "#/body" },
        data: {
          num_rows: 2,
          num_cols: 1,
          table_cells: ["Notes", cellText].map((text, row) => ({
            text,
            row_span: 1,
            col_span: 1,
            start_row_offset_idx: row,
            end_row_offset_idx: row + 1,
            start_col_offset_idx: 0,
            end_col_offset_idx: 1,
            column_header: row === 0,
          })),
        },
      },
    ],
  }))
}

async function main(): Promise<void> {
  const appConfig = requireFullAppConfig(parseConfig())
  const config = projectKnowledgeProcessingConfig(appConfig)
  const client = new DoclingServeClient({
    ...config.docling,
    hybridProbe: {
      tokenizer: config.chunking.tokenizer,
      maxTokens: config.chunking.childMaxTokens,
    },
  })
  await runFullInstallationProbe(
    client,
    config.chunking.tokenizer,
    config.chunking.childMaxTokens,
    {
      onProgress: (message) => {
        process.stderr.write(`${message}\n`)
      },
    },
  )
  process.stdout.write("Full release probe passed.\n")
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    const failure = toFullInstallationProbeError("unknown", error)
    process.stderr.write(`${formatFullProbeFailure(failure)}\n`)
    process.stderr.write(`FULL_PROBE_FAILURE stage=${failure.stage} code=${failure.code}\n`)
    process.exitCode = 1
  })
}
