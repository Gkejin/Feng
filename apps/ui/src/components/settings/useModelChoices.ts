/**
 * 设置里各处选模型共用的一份清单：模型服务里开着的服务的勾选模型，标签写「服务名 · 模型」，
 * 值写「服务编号/模型名」。模型服务一节和分工规则里的模型下拉都照这一份算。
 * 分工规则的模型最后照原样交给成员，命令行成员自己认的模型名（opus、sonnet 这类）不在清单里，
 * 下拉最后留「自己填…」给它们。
 */
import { useEffect, useState } from 'react';
import { modelChoice, parseModelServices, type ModelService } from '@feng/contracts';
import { messageOf } from '@host';

export interface ModelChoice {
  readonly value: string;
  readonly label: string;
}

/** 下拉里「自己填…」那一项的值；真存下去的是输入框里填的名字。 */
export const CUSTOM_MODEL = '<自己填>';

export function modelChoicesOf(services: readonly ModelService[]): ModelChoice[] {
  return services
    .filter((service) => service.enabled)
    .flatMap((service) =>
      service.models.map((model) => ({
        value: modelChoice(service.id, model),
        label: `${service.name} · ${model}`,
      })),
    );
}

/**
 * 原值落在哪一种：空着；在清单里；是模型服务里的模型、但那个服务关了或模型去掉了（停用）；
 * 别的都当成员自己认的模型名（自己填），照原样显示、不报停用。
 */
export type ModelValueState = 'empty' | 'listed' | 'stale' | 'custom';

export function modelValueState(
  value: string,
  choices: readonly ModelChoice[],
  services: readonly ModelService[],
): ModelValueState {
  if (value === '') return 'empty';
  if (choices.some((choice) => choice.value === value)) return 'listed';
  const slash = value.indexOf('/');
  const serviceId = slash > 0 ? value.slice(0, slash) : '';
  return services.some((service) => service.id === serviceId) ? 'stale' : 'custom';
}

/** 下拉该选中哪一项：停用的落回空值那项（跟模型服务里的下拉一样，现在用默认）。 */
export function selectValueOf(value: string, state: ModelValueState): string {
  if (state === 'listed') return value;
  if (state === 'custom') return CUSTOM_MODEL;
  return '';
}

/** 取一次模型服务清单；读不到时清单为空，原因放 problem。 */
export function useModelChoices(): {
  readonly services: readonly ModelService[];
  readonly choices: readonly ModelChoice[];
  readonly problem: string;
} {
  const [services, setServices] = useState<readonly ModelService[]>([]);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let active = true;
    void window.fengApp
      .modelServicesCommand({ op: 'list' } as never)
      .then((reply: unknown) => {
        if (!active) return;
        const raw =
          typeof reply === 'object' && reply !== null
            ? (reply as Record<string, unknown>)['services']
            : undefined;
        setServices(parseModelServices(raw ?? []).services);
        setProblem('');
      })
      .catch((error: unknown) => {
        if (active) setProblem(`没能读到模型服务清单：${messageOf(error)}`);
      });
    return () => {
      active = false;
    };
  }, []);
  return { services, choices: modelChoicesOf(services), problem };
}
