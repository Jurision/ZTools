using System;
using System.Windows.Automation;
using System.Windows.Forms;
using System.Collections.Generic;
using System.Threading;

class SelectionCheck {
    /**
     * Exercise hidden test controls only, without relying on foreground windows or real clipboard data.
     * @returns Zero on successful exit on correct selection and policy checks.
     * @throws Exception on a failed assertion.
     */
    [STAThread]
    public static int Main(){
        try { Check(); return 0; } catch(Exception e){Console.WriteLine(e.GetType().FullName); Console.WriteLine(e.Message);return 1;}
    }
    /**
     * Validate copy decisions with a fake clipboard and real UIA providers on invisible controls.
     * @returns Nothing.
     * @throws Exception when an invariant fails.
     */
    static void Check(){
        int restored=0;
        string board="fixture";
        Func<bool> restore=()=>{restored++;board="previous";return true;};
        Func<string> read=()=>board;
        dynamic row=PanelCopy.Complete(42,43,77,77,read,restore);
        if(row.text!="fixture" || restored!=1 || board!="previous")throw new Exception("restore");
        board="concurrent";
        row=PanelCopy.Complete(43,44,77,88,read,restore);
        if(row.error!="changed" || restored!=1 || board!="concurrent")throw new Exception("foreign");
        try{PanelCopy.Complete(43,44,77,77,()=>{throw new InvalidOperationException();},restore);}
        catch(InvalidOperationException){}
        if(restored!=2)throw new Exception("read failure");
        row=PanelCopy.Complete(43,44,77,77,read,()=>false);
        if(row.error!="restore")throw new Exception("failed restore");
        if(PanelCopy.Fresh(45,45,77,77) || PanelCopy.Fresh(45,46,77,78) || !PanelCopy.Fresh(45,46,77,77))
            throw new Exception("clipboard freshness");
        if(!PanelCopy.Supported(13,"") || PanelCopy.Supported(3,"") || PanelCopy.Supported(50000,"custom private"))
            throw new Exception("unsupported format");
        if(!PanelCopy.Blocked("WindowsTerminal","",new List<AutomationElement>()))
            throw new Exception("terminal");
        using(var host=new Form())
        using(var editor=new RichTextBox())
        using(var password=new TextBox()){
            var handle=host.Handle;
            host.Controls.Add(editor);
            host.Controls.Add(password);
            password.PasswordChar='*';
            editor.Text="one two three";
            editor.Select(4,3);
            // Create handles without showing or focusing the window.
            var root=AutomationElement.FromHandle(host.Handle);
            var input=AutomationElement.FromHandle(editor.Handle);
            var secret=AutomationElement.FromHandle(password.Handle);
            if(PanelSelection.Chain(secret,root)!=null)throw new Exception("password");
            var nodes=PanelSelection.Chain(input,root);
            if(nodes==null)throw new Exception("missing window affiliation");
            if(PanelSelection.Chain(input,secret)!=null) throw new Exception("wrong root");
            var result=PanelSelection.Read(nodes);
            Console.WriteLine("hidden richtext selected="+(result=="two"));
            if(result!="two")throw new Exception("real selection");
            nodes.Insert(0,root);
            if(PanelSelection.Read(nodes)!="two")throw new Exception("ancestor");
            editor.Text="前缀 中文选区 后缀";
            editor.Select(3,4);
            if(PanelSelection.Read(nodes)!="中文选区")throw new Exception("unicode selection");
            using(var plain=new TextBox()){
                host.Controls.Add(plain);
                plain.Text="abc中文def";
                plain.Select(3,2);
                var plainNodes=PanelSelection.Chain(AutomationElement.FromHandle(plain.Handle),root);
                if(PanelSelection.Read(plainNodes)!="中文")throw new Exception("plain text selection");
                plain.Select(0,0);
                if(PanelSelection.Read(plainNodes)!=null)throw new Exception("caret only");
            }
            // Check a multiline selection and the length boundary without touching the real clipboard.
            editor.Text="甲乙\n丙丁";
            editor.Select(1,3);
            var multiline=PanelSelection.Read(nodes);
            if(multiline==null || multiline.Replace("\r\n","\n").Replace("\r","\n")!="乙\n丙")throw new Exception("multiline");
            editor.Text=new String('x',32769);
            editor.SelectAll();
            if(PanelSelection.Read(nodes)!=null)throw new Exception("oversize");
            editor.Select(0,32768);
            if((PanelSelection.Read(nodes)??"").Length!=32768)throw new Exception("boundary");
            editor.Select(4,0);
            if(PanelSelection.Read(nodes)!=null)throw new Exception("no selection");
        }
        Console.WriteLine("hidden controls, selection and copy guards OK");
    }
}
