import {queryData,type QueryOptions} from '../query-data.js';
import {replaceInFiles,type ReplaceOptions} from '../replace-in-files.js';
import type {ToolRegistry} from '../tool-registry.js';
import type {ToolInvocation} from '../tool-context.js';

export function registerDataTools(registry:ToolRegistry<ToolInvocation>) {
  registry.bind('query_data',async({args,required})=>{
    const {format,sheet,rows_path,where,select,group_by,metrics,sort,limit,offset}=args as QueryOptions;
    return JSON.stringify(await queryData({path:required('path'),format,sheet,rows_path,where,select,group_by,metrics,sort,limit,offset}));
  });
  registry.bind('replace_in_files',async({args,required,client})=>{
    const {include,old_text,new_text,regex,ignore_case,apply,expected_replacements}=args as ReplaceOptions;
    return JSON.stringify(await replaceInFiles({path:required('path'),include,old_text,new_text,regex:regex===true,ignore_case:ignore_case===true,apply:apply===true,expected_replacements},client));
  });
}
