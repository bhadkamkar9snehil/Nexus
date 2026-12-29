/** Runs inside Windows PowerShell, which brings the SQL Server client. Answers with one JSON line per column list, row, message and error. */
export const SQL_HOST = String.raw`using System;using System.Collections;using System.Collections.Generic;using System.Data;using System.Data.SqlClient;using System.Globalization;using System.IO;using System.Text;using System.Web.Script.Serialization;
public static class NexusSql {
  static readonly JavaScriptSerializer Json=new JavaScriptSerializer{MaxJsonLength=int.MaxValue};
  static StreamWriter Out;
  static void Say(string kind,object value){Out.WriteLine("{\"kind\":\""+kind+"\",\"value\":"+Json.Serialize(value)+"}");}
  static string Number(object v){return Convert.ToString(v,CultureInfo.InvariantCulture);}
  static object Bytes(byte[] b,int max){return "0x"+BitConverter.ToString(b,0,Math.Min(b.Length,max/2)).Replace("-","")+(b.Length>max/2?"... ("+b.Length+" bytes)":"");}
  static object Date(DateTime d){return d.ToString(d.Ticks%TimeSpan.TicksPerSecond==0?"yyyy-MM-ddTHH:mm:ss":"yyyy-MM-ddTHH:mm:ss.FFFFFFF",CultureInfo.InvariantCulture);}
  static object Real(object v){var n=Convert.ToDouble(v);return double.IsNaN(n)||double.IsInfinity(n)?(object)Number(v):v;}
  static object Text(string t,int max){return t.Length>max?t.Substring(0,max)+"... ("+t.Length+" characters)":t;}
  static object Exact(object v){var s=Number(v);return s.TrimStart('-').Replace(".","").Length>15?(object)s:v;}
  static object Plain(object v,int max){
    if(v is DBNull)return null;
    if(v is DateTime)return Date((DateTime)v);
    if(v is DateTimeOffset)return ((DateTimeOffset)v).ToString("o",CultureInfo.InvariantCulture);
    if(v is byte[])return Bytes((byte[])v,max);
    if(v is long||v is decimal)return Exact(v);
    if(v is double||v is float)return Real(v);
    if(v is bool||v is int||v is short||v is byte)return v;
    return Text(Number(v),max);
  }
  static object Cell(SqlDataReader r,int i,int max){try{return Plain(r.GetValue(i),max);}catch(Exception e){return "(unreadable "+r.GetDataTypeName(i)+": "+e.Message+")";}}
  static void Rows(SqlDataReader r,int maxRows,int maxCell){
    var cols=new List<object>();for(int i=0;i<r.FieldCount;i++)cols.Add(new[]{r.GetName(i),r.GetDataTypeName(i)});
    Say("columns",cols);
    long n=0;var cells=new object[r.FieldCount];
    while(r.Read()){if(n++>=maxRows)continue;for(int i=0;i<cells.Length;i++)cells[i]=Cell(r,i,maxCell);Say("row",cells);}
    Say("rows",n);
  }
  static void Read(SqlCommand cmd,int maxRows,int maxCell){
    using(var r=cmd.ExecuteReader()){
      do{if(r.FieldCount>0)Rows(r,maxRows,maxCell);}while(r.NextResult());
      if(r.RecordsAffected>=0)Say("affected",r.RecordsAffected);
    }
  }
  static void Fail(SqlException e,int batch){
    foreach(SqlError x in e.Errors)if(x.Class>10||e.Errors.Count==1)Say("error",new Dictionary<string,object>{{"number",x.Number},{"severity",(int)x.Class},{"state",(int)x.State},{"line",x.LineNumber},{"procedure",x.Procedure},{"message",x.Message},{"batch",batch}});
  }
  static int At;
  static void Steps(SqlConnection c,SqlTransaction tran,Dictionary<string,object> j){
    foreach(Dictionary<string,object> step in (ArrayList)j["batches"]){
      At=(int)step["index"];Say("batch",At);
      using(var cmd=c.CreateCommand()){
        cmd.CommandText=(string)step["text"];cmd.CommandTimeout=(int)j["timeout"];cmd.Transaction=tran;
        foreach(var v in (Dictionary<string,object>)j["values"])cmd.Parameters.AddWithValue("@"+v.Key,v.Value??DBNull.Value);
        Read(cmd,(int)j["rows"],(int)j["cell"]);
      }
    }
    At=0;
  }
  static bool Lost;
  static void Guarded(SqlConnection c,SqlTransaction tran,Dictionary<string,object> j){
    try{Steps(c,tran,j);}finally{Lost=tran!=null&&tran.Connection==null;}
  }
  static string Finish(SqlTransaction tran,bool commit){
    if(tran==null)return "done";
    if(Lost)return "transaction_ended";
    if(commit){tran.Commit();return "committed";}
    tran.Rollback();return "rolled_back";
  }
  public static void Run(string job,string user,string password,Stream stdout){
    Out=new StreamWriter(stdout,new UTF8Encoding(false));
    var j=Json.Deserialize<Dictionary<string,object>>(job);
    var b=new SqlConnectionStringBuilder{DataSource=(string)j["server"],InitialCatalog=(string)j["database"],ApplicationName="Nexus run_sql",Pooling=false,ConnectTimeout=15};
    if(user==null)b.IntegratedSecurity=true;else{b.UserID=user;b.Password=password;}
    SqlTransaction tran=null;string end=null;
    try{
      using(var c=new SqlConnection(b.ConnectionString)){
        c.InfoMessage+=(s,e)=>{foreach(SqlError x in e.Errors)Say("message",x.Message);};
        c.Open();
        if((bool)j["transaction"])tran=c.BeginTransaction();
        Guarded(c,tran,j);
        end=Finish(tran,(bool)j["commit"]);
      }
    }catch(SqlException e){Fail(e,At);}
    catch(Exception e){Say("error",new Dictionary<string,object>{{"message",e.Message},{"batch",At}});}
    Say("end",end??(Lost?"transaction_ended":tran!=null?"rolled_back":"stopped"));
    Out.Flush();
  }
}`;
/** The login is read from the saved file here and never passes through Nexus itself. */
export const SQL_SCRIPT = `$ErrorActionPreference='Stop'
$reader=New-Object IO.StreamReader([Console]::OpenStandardInput(),(New-Object Text.UTF8Encoding $false));$login=$reader.ReadLine();$job=$reader.ReadLine();$code=$reader.ReadToEnd()
$user=[NullString]::Value;$password=[NullString]::Value
if($login){$saved=Import-Clixml -LiteralPath $login;if($saved -isnot [Management.Automation.PSCredential]){throw 'credential_file does not hold a login saved with Get-Credential and Export-Clixml'};$user=$saved.UserName;$password=$saved.GetNetworkCredential().Password}
Add-Type -TypeDefinition $code -ReferencedAssemblies System.Data,System.Xml,System.Web.Extensions
[NexusSql]::Run($job,$user,$password,[Console]::OpenStandardOutput())`;
