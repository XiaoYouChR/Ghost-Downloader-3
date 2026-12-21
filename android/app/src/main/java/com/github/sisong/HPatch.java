package com.github.sisong;

public class HPatch {
    static { System.loadLibrary("hpatchz"); }

    public static native int patch(String oldFileName, String diffFileName, String outNewFileName, long cacheMemory, int _threadNum, boolean isChecksumNewData);

    public static final int patch(String oldFileName, String diffFileName, String outNewFileName) {
        return patch(oldFileName, diffFileName, outNewFileName, 1024 * 1024 * 4, 1, true);
    }
}
