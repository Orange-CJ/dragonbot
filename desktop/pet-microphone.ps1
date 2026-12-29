# Only loaded on explicit opt-in. There are no callbacks on unmanaged threads.
# The panel drains a bounded WinMM input queue and discards it on any pause.
function Initialize-PetMicrophone {
    if('DragonBot.PetMicrophone' -as [type]){return}
    Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;

namespace DragonBot {
    public sealed class PetMicrophone : IDisposable {
        [StructLayout(LayoutKind.Sequential, Pack=2)] struct Format {
            public ushort tag, channels;
            public uint rate, bytesPerSec;
            public ushort align, bits, extra;
        }
        [StructLayout(LayoutKind.Sequential)] struct Header {
            public IntPtr data;
            public uint length, recorded;
            public UIntPtr user;
            public uint flags, loops;
            public IntPtr next;
            public UIntPtr reserved;
        }
        [DllImport("winmm.dll")] static extern int waveInOpen(out IntPtr h, uint id, ref Format fmt, IntPtr callback, IntPtr instance, uint flags);
        [DllImport("winmm.dll")] static extern int waveInPrepareHeader(IntPtr h, IntPtr p, int size);
        [DllImport("winmm.dll")] static extern int waveInUnprepareHeader(IntPtr h, IntPtr p, int size);
        [DllImport("winmm.dll")] static extern int waveInAddBuffer(IntPtr h, IntPtr p, int size);
        [DllImport("winmm.dll")] static extern int waveInStart(IntPtr h);
        [DllImport("winmm.dll")] static extern int waveInReset(IntPtr h);
        [DllImport("winmm.dll")] static extern int waveInClose(IntPtr h);
        [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
        [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h, int index, StringBuilder s, uint length, out uint used);
        [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);

        public static bool Unlocked() {
            IntPtr desktop=OpenInputDesktop(0, false, 1);
            if(desktop==IntPtr.Zero)return false;
            try {
                var name=new StringBuilder(128);
                uint used;
                return GetUserObjectInformation(desktop, 2, name, 256, out used)
                    && String.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase);
            } finally { CloseDesktop(desktop); }
        }
        const int bytes=2048, count=16; // 64 ms x 16, mono signed 16-bit
        static readonly int size=Marshal.SizeOf(typeof(Header));
        readonly IntPtr[] slots=new IntPtr[count];
        readonly byte[] clear=new byte[size+bytes];
        IntPtr handle;
        int cursor, prepared;
        static void Check(int code) { if(code!=0)throw new InvalidOperationException("microphone"); }

        public PetMicrophone() {
            var fmt=new Format { tag=1, channels=1, rate=16000, bytesPerSec=32000, align=2, bits=16 };
            try {
                Check(waveInOpen(out handle, UInt32.MaxValue, ref fmt, IntPtr.Zero, IntPtr.Zero, 0));
                for(int i=0;i<count;i++) {
                    var slot=slots[i]=Marshal.AllocHGlobal(size+bytes);
                    Marshal.StructureToPtr(new Header { data=IntPtr.Add(slot,size), length=bytes },slot,false);
                    Check(waveInPrepareHeader(handle,slot,size));
                    prepared++;
                    Check(waveInAddBuffer(handle,slot,size));
                }
                Check(waveInStart(handle));
            } catch { Dispose(); throw; }
        }
        public byte[] Drain() {
            if(handle==IntPtr.Zero)throw new ObjectDisposedException("microphone");
            byte[] result=new byte[bytes*count];
            int offset=0;
            for(int i=0;i<count;i++) {
                IntPtr ptr=slots[cursor];
                Header hdr=(Header)Marshal.PtrToStructure(ptr,typeof(Header));
                if((hdr.flags & 1)==0)break;
                if(hdr.recorded!=bytes || i==count-1)throw new InvalidOperationException("capture interrupted");
                Marshal.Copy(hdr.data,result,offset,bytes);
                offset+=bytes;
                Check(waveInAddBuffer(handle,ptr,size));
                cursor=(cursor+1)%count;
            }
            Array.Resize(ref result,offset);
            return result;
        }
        public void Dispose() {
            if(handle==IntPtr.Zero)return;
            waveInReset(handle);
            for(int i=0;i<slots.Length;i++) {
                if(slots[i]==IntPtr.Zero)continue;
                // A driver must return the buffer before its memory is freed.
                if(i<prepared && waveInUnprepareHeader(handle,slots[i],size)!=0)continue;
                Marshal.Copy(clear,0,slots[i],size+bytes);
                Marshal.FreeHGlobal(slots[i]);
                slots[i]=IntPtr.Zero;
            }
            waveInClose(handle);
            handle=IntPtr.Zero;
        }
    }
}
'@
}
