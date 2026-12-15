/**
 * 走查第 89、90 条：输入框里 Ctrl+V 粘贴图片、文件、文件夹，拖进文件和文件夹，都按本机路径挂成芯片、不复制；
 * 截图这类没存在电脑上的图挂成标红的芯片说清原因；从文档里复制的一段字捎着的图不挂，照常贴字。
 */
import { describe, expect, it } from 'vitest';
import {
  attachmentKind,
  attachmentsOf,
  folderAttachment,
  pastedAttachments,
  splitAttachments,
  transferItems,
  withAttachments,
  type TransferLike,
} from '../../apps/ui/src/host/kit/attachments';

/** 照浏览器剪贴板的样子造一包：文件列表、条目（认得出文件夹）、纯文本。 */
function clipboard(
  files: readonly { readonly file: File; readonly folder?: boolean }[],
  plain = '',
): TransferLike & { getData: (format: string) => string } {
  return {
    files: files.map((item) => item.file),
    items: files.map((item) => ({
      kind: 'file',
      webkitGetAsEntry: () => ({ isDirectory: item.folder === true }),
    })),
    getData: (format: string) => (format === 'text/plain' ? plain : ''),
  };
}

/** 假的本机路径表：外壳 webUtils.getPathForFile 的替身，截图这类没存盘的拿不到路径。 */
function pathsOf(table: ReadonlyMap<File, string>): (file: File) => string {
  return (file) => table.get(file) ?? '';
}

describe('粘贴图片和文件进输入框', () => {
  it('资源管理器里复制的图片文件：按本机路径挂上，带大小，画图片图标', () => {
    const shot = new File([new Uint8Array(2048)], '截图.png', { type: 'image/png' });
    const result = pastedAttachments(
      clipboard([{ file: shot }]),
      pathsOf(new Map([[shot, 'D:\\图片\\截图.png']])),
    );
    expect(result.handled).toBe(true);
    expect(result.attachments).toEqual([
      { name: '截图.png', path: 'D:\\图片\\截图.png', size: 2048 },
    ]);
    expect(attachmentKind(result.attachments[0]!)).toBe('image');
  });

  it('截图（剪贴板里只有位图、没存在电脑上）：挂成没有路径的芯片，界面标红说清要先存成文件', () => {
    const bitmap = new File([new Uint8Array(10)], 'image.png', { type: 'image/png' });
    const result = pastedAttachments(clipboard([{ file: bitmap }]), pathsOf(new Map()));
    expect(result.handled).toBe(true);
    expect(result.attachments).toEqual([{ name: 'image.png', path: '', size: 10 }]);
  });

  it('从文档里复制一段字顺带捎了张图：照常贴字，不挂图', () => {
    const bitmap = new File([new Uint8Array(10)], 'image.png', { type: 'image/png' });
    const result = pastedAttachments(
      clipboard([{ file: bitmap }], '复制的一段话'),
      pathsOf(new Map()),
    );
    expect(result).toEqual({ attachments: [], handled: false });
  });

  it('剪贴板里只有字：不管，浏览器照常贴进框里', () => {
    expect(pastedAttachments(clipboard([], '只是字'))).toEqual({ attachments: [], handled: false });
    expect(pastedAttachments(null)).toEqual({ attachments: [], handled: false });
  });

  it('复制的文件夹：路径末尾带分隔符、不带大小，画文件夹图标', () => {
    const folder = new File([], '素材');
    const result = pastedAttachments(
      clipboard([{ file: folder, folder: true }]),
      pathsOf(new Map([[folder, 'D:\\工作\\素材']])),
    );
    expect(result.attachments).toEqual([{ name: '素材', path: 'D:\\工作\\素材\\' }]);
    expect(attachmentKind(result.attachments[0]!)).toBe('folder');
  });
});

describe('拖进来的任何东西都按路径挂上', () => {
  it('文件、文件夹混着拖：按顺序认出哪个是文件夹', () => {
    const doc = new File([new Uint8Array(5)], '需求.docx');
    const dir = new File([], 'src');
    const items = transferItems(clipboard([{ file: doc }, { file: dir, folder: true }]));
    expect(items.map((item) => item.folder)).toEqual([false, true]);
    const chips = attachmentsOf(
      items,
      pathsOf(
        new Map([
          [doc, 'C:\\项目\\需求.docx'],
          [dir, '/home/某人/项目/src'],
        ]),
      ),
    );
    expect(chips).toEqual([
      { name: '需求.docx', path: 'C:\\项目\\需求.docx', size: 5 },
      { name: 'src', path: '/home/某人/项目/src/' },
    ]);
    expect(chips.map(attachmentKind)).toEqual(['file', 'folder']);
  });

  it('文件夹的路径随消息发出去再拆回来，仍认得出是文件夹', () => {
    const chip = folderAttachment('D:\\工作\\素材\\');
    expect(chip).toEqual({ name: '素材', path: 'D:\\工作\\素材\\' });
    const { files } = splitAttachments(withAttachments('看看这个文件夹', [chip]));
    expect(files).toEqual([chip]);
    expect(attachmentKind(files[0]!)).toBe('folder');
  });

  it('整个盘当文件夹挂：名字里不留冒号，附件行还拆得开', () => {
    const chip = folderAttachment('D:\\');
    expect(chip.name).toBe('D');
    expect(splitAttachments(withAttachments('', [chip])).files).toEqual([chip]);
  });

  it('读条目出错时当文件处理，不整包丢掉', () => {
    const file = new File([new Uint8Array(1)], 'a.txt');
    const items = transferItems({
      files: [file],
      items: [
        {
          kind: 'file',
          webkitGetAsEntry: () => {
            throw new Error('读不了');
          },
        },
      ],
    });
    expect(items).toEqual([{ file, folder: false }]);
  });
});
