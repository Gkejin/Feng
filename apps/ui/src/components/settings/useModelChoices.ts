/**
 * 设置里选模型共用的一份清单：模型服务里开着的服务的勾选模型，标签写「服务名 · 模型」，
 * 值写「服务编号/模型名」，模型服务一节的下拉照这一份算。
 * 分工规则里的模型照原样交给成员命令行，成员不认模型服务的模型：那里填成员自己认的名字，
 * 这里只给它一句说明，和「填的是不是模型服务里的模型」的判断。
 */
import { useEffect, useState } from 'react';
import { modelChoice, parseModelServices, type ModelService } from '@feng/contracts';
import { messageOf } from '@host';

export interface ModelChoice {
  readonly value: string;
  readonly label: string;
}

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
 * 分工规则里填模型的说明：那里的模型照原样交给成员命令行，只有成员自己认的名字管用。
 */
export const MEMBER_MODEL_NOTE =
  '这里填成员自己认的模型名，照原样交给成员，比如 Claude Code 填 opus、sonnet。模型服务里的模型只给风和主会话用，成员不认；有的成员不支持单设模型，派活时会提示。';

/** 分工规则里填了模型服务的模型时，那格下写的话。 */
export const SERVICE_MODEL_WARNING =
  '这是模型服务里的模型，成员不认：改成成员自己认的模型名，或清空交给成员默认';

/**
 * 这串字是不是模型服务里的模型：「服务编号/模型名」，服务编号在模型服务清单里找得到（开没开都算）。
 * opus 这类成员自己认的名字、空串、服务编号找不到的都不算。
 */
export function isServiceModel(value: string, services: readonly ModelService[]): boolean {
  const slash = value.indexOf('/');
  if (slash <= 0) return false;
  const serviceId = value.slice(0, slash);
  return services.some((service) => service.id === serviceId);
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
