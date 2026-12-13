export interface 索引范围 {
  名称: string;
  根目录: string;
  遍历: '递归' | '一层子目录';
}

export interface 范围配置 {
  索引范围: 索引范围[];
  排除目录名: string[];
  文件扩展名: string[];
  单块最多字数: number;
  // 仅作外部 API 向量的标识；内置本地模型已移除，留空即走 FTS5 字面与标题检索。
  嵌入模型?: string;
}

export interface 文件记录 {
  路径: string;
  相对路径: string;
  范围: string;
  修改时间毫秒: number;
  修改时间: string;
  大小: number;
}

export interface 文本块 {
  块标识: string;
  文件路径: string;
  相对路径: string;
  范围: string;
  标题: string;
  标题层级: number;
  标题路径: string[];
  起始行: number;
  结束行: number;
  内容: string;
  修改时间毫秒: number;
  修改时间: string;
  文件大小: number;
}

export interface 索引结果 {
  扫描文件数: number;
  新增文件数: number;
  更新文件数: number;
  未变文件数: number;
  删除文件数: number;
  索引块数: number;
}

export interface 查询命中 {
  块标识: string;
  文件路径: string;
  相对路径: string;
  标题: string;
  标题层级: number;
  起始行: number;
  结束行: number;
  内容: string;
  修改时间: string;
  分值: number;
  mode?: string;
}
