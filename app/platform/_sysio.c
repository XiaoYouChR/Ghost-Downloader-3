#define PY_SSIZE_T_CLEAN
#include <Python.h>
#include <errno.h>
#include <malloc.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winioctl.h>

#define MAX_COALESCE_BYTES (1024 * 1024)
#define STACK_BATCH_CAP 64
#define INSERTION_SORT_CAP 32

typedef struct {
    uint64_t offset;
    const uint8_t *data;
    size_t size;
} WriteSpan;

typedef struct {
    PyObject_HEAD
    HANDLE handle;
    uint8_t *scratch;
} FileHandleObject;

static int compareSpan(const void *a, const void *b) {
    uint64_t oa = ((const WriteSpan *)a)->offset;
    uint64_t ob = ((const WriteSpan *)b)->offset;
    if (oa < ob) {
        return -1;
    }
    if (oa > ob) {
        return 1;
    }
    return 0;
}

static DWORD writeAll(HANDLE handle, uint64_t offset, const uint8_t *data, size_t size) {
    size_t writtenTotal = 0;
    while (writtenTotal < size) {
        OVERLAPPED overlapped;
        memset(&overlapped, 0, sizeof(overlapped));
        uint64_t current = offset + writtenTotal;
        overlapped.Offset = (DWORD)(current & 0xFFFFFFFFULL);
        overlapped.OffsetHigh = (DWORD)(current >> 32);

        size_t remaining = size - writtenTotal;
        DWORD toWrite = remaining > 0x7FFFFFFFU ? 0x7FFFFFFFU : (DWORD)remaining;
        DWORD written = 0;
        if (!WriteFile(handle, data + writtenTotal, toWrite, &written, &overlapped)) {
            return GetLastError();
        }
        if (written == 0) {
            return ERROR_WRITE_FAULT;
        }
        writtenTotal += written;
    }
    return ERROR_SUCCESS;
}

static const WriteSpan *sortIfNoOverlap(const WriteSpan *src, WriteSpan *tmp, size_t count) {
    int isOrdered = 1;
    uint64_t prevEnd = src[0].offset + src[0].size;
    for (size_t i = 1; i < count; i++) {
        if (src[i].offset < prevEnd) {
            isOrdered = 0;
            break;
        }
        prevEnd = src[i].offset + src[i].size;
    }
    if (isOrdered) {
        return src;
    }

    memcpy(tmp, src, count * sizeof(WriteSpan));
    if (count <= INSERTION_SORT_CAP) {
        for (size_t i = 1; i < count; i++) {
            WriteSpan key = tmp[i];
            size_t j = i;
            while (j > 0 && tmp[j - 1].offset > key.offset) {
                tmp[j] = tmp[j - 1];
                j--;
            }
            tmp[j] = key;
        }
    } else {
        qsort(tmp, count, sizeof(WriteSpan), compareSpan);
    }

    prevEnd = tmp[0].offset + tmp[0].size;
    for (size_t i = 1; i < count; i++) {
        if (tmp[i].offset < prevEnd) {
            return src;
        }
        prevEnd = tmp[i].offset + tmp[i].size;
    }
    return tmp;
}

static DWORD writeSpans(HANDLE handle, uint8_t **scratch, const WriteSpan *spans, size_t count) {
    size_t index = 0;
    while (index < count) {
        uint64_t startOffset = spans[index].offset;
        const uint8_t *firstData = spans[index].data;
        size_t firstSize = spans[index].size;
        index++;

        if (
            index >= count
            || spans[index].offset != startOffset + firstSize
            || firstSize >= MAX_COALESCE_BYTES
            || spans[index].size > MAX_COALESCE_BYTES - firstSize
        ) {
            DWORD err = writeAll(handle, startOffset, firstData, firstSize);
            if (err != ERROR_SUCCESS) {
                return err;
            }
            continue;
        }

        if (*scratch == NULL) {
            *scratch = (uint8_t *)_aligned_malloc(MAX_COALESCE_BYTES, 4096);
            if (*scratch == NULL) {
                return ERROR_NOT_ENOUGH_MEMORY;
            }
        }

        uint8_t *buf = *scratch;
        memcpy(buf, firstData, firstSize);
        size_t pos = firstSize;
        uint64_t endOffset = startOffset + firstSize;
        while (index < count && spans[index].offset == endOffset) {
            size_t nextSize = spans[index].size;
            if (nextSize > MAX_COALESCE_BYTES - pos) {
                break;
            }
            memcpy(buf + pos, spans[index].data, nextSize);
            pos += nextSize;
            endOffset += nextSize;
            index++;
        }

        DWORD err = writeAll(handle, startOffset, buf, pos);
        if (err != ERROR_SUCCESS) {
            return err;
        }
    }
    return ERROR_SUCCESS;
}

static DWORD truncateHandle(HANDLE handle, int64_t size) {
    DWORD bytesReturned = 0;
    DeviceIoControl(handle, FSCTL_SET_SPARSE, NULL, 0, NULL, 0, &bytesReturned, NULL);

    FILE_END_OF_FILE_INFO eofInfo;
    eofInfo.EndOfFile.QuadPart = (LONGLONG)size;
    if (!SetFileInformationByHandle(handle, FileEndOfFileInfo, &eofInfo, sizeof(eofInfo))) {
        return GetLastError();
    }
    return ERROR_SUCCESS;
}

static void closeHandle(FileHandleObject *self) {
    HANDLE handle = self->handle;
    uint8_t *scratch = self->scratch;
    self->handle = INVALID_HANDLE_VALUE;
    self->scratch = NULL;

    if (handle != INVALID_HANDLE_VALUE || scratch != NULL) {
        Py_BEGIN_ALLOW_THREADS
        if (handle != INVALID_HANDLE_VALUE) {
            CloseHandle(handle);
        }
        if (scratch != NULL) {
            _aligned_free(scratch);
        }
        Py_END_ALLOW_THREADS
    }
}

static void FileHandle_dealloc(FileHandleObject *self) {
    closeHandle(self);
    Py_TYPE(self)->tp_free((PyObject *)self);
}

static PyObject *FileHandle_new(PyTypeObject *type, PyObject *Py_UNUSED(args), PyObject *Py_UNUSED(kwds)) {
    FileHandleObject *self = (FileHandleObject *)type->tp_alloc(type, 0);
    if (self != NULL) {
        self->handle = INVALID_HANDLE_VALUE;
        self->scratch = NULL;
    }
    return (PyObject *)self;
}

static int FileHandle_init(FileHandleObject *self, PyObject *args, PyObject *kwds) {
    static char *kwlist[] = {"path", NULL};
    PyObject *pathObj = NULL;
    if (!PyArg_ParseTupleAndKeywords(args, kwds, "O", kwlist, &pathObj)) {
        return -1;
    }

    PyObject *pathStr = NULL;
    if (!PyUnicode_FSDecoder(pathObj, &pathStr)) {
        return -1;
    }
    wchar_t *wpath = PyUnicode_AsWideCharString(pathStr, NULL);
    Py_DECREF(pathStr);
    if (wpath == NULL) {
        return -1;
    }

    closeHandle(self);

    HANDLE handle;
    DWORD err = ERROR_SUCCESS;
    Py_BEGIN_ALLOW_THREADS
    handle = CreateFileW(
        wpath,
        GENERIC_READ | GENERIC_WRITE,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        NULL,
        OPEN_ALWAYS,
        FILE_ATTRIBUTE_NORMAL,
        NULL
    );
    if (handle == INVALID_HANDLE_VALUE) {
        err = GetLastError();
    }
    Py_END_ALLOW_THREADS
    PyMem_Free(wpath);

    if (handle == INVALID_HANDLE_VALUE) {
        PyErr_SetExcFromWindowsErrWithFilenameObject(PyExc_OSError, (int)err, pathObj);
        return -1;
    }
    self->handle = handle;
    return 0;
}

static PyObject *FileHandle_writeBatch(FileHandleObject *self, PyObject *batchObj) {
    if (self->handle == INVALID_HANDLE_VALUE) {
        PyErr_SetString(PyExc_ValueError, "I/O operation on closed file");
        return NULL;
    }
    if (!PyList_Check(batchObj)) {
        PyErr_SetString(PyExc_TypeError, "batch must be a list of (offset, buffer)");
        return NULL;
    }

    // 不可变快照防止回调变异 batchObj，同时在无 GIL 期间保活 bytes 对象
    PyObject *snapshot = PyList_AsTuple(batchObj);
    if (snapshot == NULL) {
        return NULL;
    }

    Py_ssize_t count = PyTuple_GET_SIZE(snapshot);
    if (count == 0) {
        Py_DECREF(snapshot);
        Py_RETURN_NONE;
    }

    WriteSpan stackSpans[STACK_BATCH_CAP];
    WriteSpan stackSorted[STACK_BATCH_CAP];
    Py_buffer stackViews[STACK_BATCH_CAP];

    WriteSpan *heapSpans = NULL;
    Py_buffer *heapViews = NULL;
    WriteSpan *spans = stackSpans;
    WriteSpan *sorted = stackSorted;
    Py_buffer *views = stackViews;

    Py_ssize_t pinnedCount = 0;
    size_t spanCount = 0;
    PyObject *result = NULL;

    if (count > STACK_BATCH_CAP) {
        heapSpans = (WriteSpan *)malloc((size_t)count * 2 * sizeof(WriteSpan));
        heapViews = (Py_buffer *)malloc((size_t)count * sizeof(Py_buffer));
        if (heapSpans == NULL || heapViews == NULL) {
            PyErr_NoMemory();
            goto cleanup;
        }
        spans = heapSpans;
        sorted = heapSpans + count;
        views = heapViews;
    }

    for (Py_ssize_t i = 0; i < count; i++) {
        PyObject *item = PyTuple_GET_ITEM(snapshot, i);
        if (!PyTuple_Check(item) || PyTuple_GET_SIZE(item) != 2) {
            PyErr_SetString(PyExc_TypeError, "each batch item must be a (offset, buffer) tuple");
            goto cleanup;
        }
        long long offset = PyLong_AsLongLong(PyTuple_GET_ITEM(item, 0));
        if (offset == -1 && PyErr_Occurred()) {
            goto cleanup;
        }
        if (offset < 0) {
            PyErr_SetString(PyExc_OverflowError, "offset must be non-negative");
            goto cleanup;
        }

        PyObject *bufObj = PyTuple_GET_ITEM(item, 1);
        const uint8_t *data = NULL;
        size_t size = 0;
        if (PyBytes_CheckExact(bufObj)) {
            data = (const uint8_t *)PyBytes_AS_STRING(bufObj);
            size = (size_t)PyBytes_GET_SIZE(bufObj);
        } else {
            if (PyObject_GetBuffer(bufObj, &views[pinnedCount], PyBUF_SIMPLE) < 0) {
                goto cleanup;
            }
            data = (const uint8_t *)views[pinnedCount].buf;
            size = (size_t)views[pinnedCount].len;
            pinnedCount++;
        }

        if ((uint64_t)size > (uint64_t)INT64_MAX - (uint64_t)offset) {
            PyErr_SetString(PyExc_OverflowError, "offset + size exceeds 64-bit signed range");
            goto cleanup;
        }
        if (size == 0) {
            continue;
        }
        spans[spanCount].offset = (uint64_t)offset;
        spans[spanCount].data = data;
        spans[spanCount].size = size;
        spanCount++;
    }

    if (spanCount > 0) {
        if (self->handle == INVALID_HANDLE_VALUE) {
            PyErr_SetString(PyExc_ValueError, "I/O operation on closed file");
            goto cleanup;
        }
        DWORD err = ERROR_SUCCESS;
        HANDLE handle = self->handle;
        uint8_t *scratch = self->scratch;
        self->scratch = NULL;

        Py_BEGIN_ALLOW_THREADS
        const WriteSpan *ordered = (spanCount > 1) ? sortIfNoOverlap(spans, sorted, spanCount) : spans;
        err = writeSpans(handle, &scratch, ordered, spanCount);
        Py_END_ALLOW_THREADS

        if (scratch != NULL) {
            if (self->handle != INVALID_HANDLE_VALUE && self->scratch == NULL) {
                self->scratch = scratch;
            } else {
                _aligned_free(scratch);
            }
        }

        if (err == ERROR_NOT_ENOUGH_MEMORY) {
            PyErr_NoMemory();
            goto cleanup;
        }
        if (err == ERROR_WRITE_FAULT) {
            errno = EIO;
            PyErr_SetFromErrno(PyExc_OSError);
            goto cleanup;
        }
        if (err != ERROR_SUCCESS) {
            PyErr_SetFromWindowsErr((int)err);
            goto cleanup;
        }
    }

    result = Py_NewRef(Py_None);

cleanup:
    for (Py_ssize_t i = 0; i < pinnedCount; i++) {
        PyBuffer_Release(&views[i]);
    }
    free(heapViews);
    free(heapSpans);
    Py_DECREF(snapshot);
    return result;
}

static PyObject *FileHandle_truncate(FileHandleObject *self, PyObject *sizeObj) {
    if (self->handle == INVALID_HANDLE_VALUE) {
        PyErr_SetString(PyExc_ValueError, "I/O operation on closed file");
        return NULL;
    }
    long long size = PyLong_AsLongLong(sizeObj);
    if (size == -1 && PyErr_Occurred()) {
        return NULL;
    }
    if (size < 0) {
        PyErr_SetString(PyExc_OverflowError, "size must be non-negative");
        return NULL;
    }
    if (self->handle == INVALID_HANDLE_VALUE) {
        PyErr_SetString(PyExc_ValueError, "I/O operation on closed file");
        return NULL;
    }

    DWORD err = ERROR_SUCCESS;
    HANDLE handle = self->handle;
    Py_BEGIN_ALLOW_THREADS
    err = truncateHandle(handle, (int64_t)size);
    Py_END_ALLOW_THREADS

    if (err != ERROR_SUCCESS) {
        PyErr_SetFromWindowsErr((int)err);
        return NULL;
    }
    Py_RETURN_NONE;
}

static PyObject *FileHandle_close(FileHandleObject *self, PyObject *Py_UNUSED(ignored)) {
    closeHandle(self);
    Py_RETURN_NONE;
}

static PyObject *FileHandle_enter(FileHandleObject *self, PyObject *Py_UNUSED(ignored)) {
    if (self->handle == INVALID_HANDLE_VALUE) {
        PyErr_SetString(PyExc_ValueError, "I/O operation on closed file");
        return NULL;
    }
    return Py_NewRef((PyObject *)self);
}

static PyObject *FileHandle_exit(FileHandleObject *self, PyObject *Py_UNUSED(args)) {
    closeHandle(self);
    Py_RETURN_NONE;
}

static PyMethodDef FileHandle_methods[] = {
    {"writeBatch", (PyCFunction)FileHandle_writeBatch, METH_O, NULL},
    {"truncate", (PyCFunction)FileHandle_truncate, METH_O, NULL},
    {"close", (PyCFunction)FileHandle_close, METH_NOARGS, NULL},
    {"__enter__", (PyCFunction)FileHandle_enter, METH_NOARGS, NULL},
    {"__exit__", (PyCFunction)FileHandle_exit, METH_VARARGS, NULL},
    {NULL, NULL, 0, NULL}
};

static PyTypeObject FileHandleType = {
    PyVarObject_HEAD_INIT(NULL, 0)
    .tp_name = "app.platform._sysio.FileHandle",
    .tp_basicsize = sizeof(FileHandleObject),
    .tp_itemsize = 0,
    .tp_dealloc = (destructor)FileHandle_dealloc,
    .tp_flags = Py_TPFLAGS_DEFAULT,
    .tp_methods = FileHandle_methods,
    .tp_init = (initproc)FileHandle_init,
    .tp_new = FileHandle_new,
};

static struct PyModuleDef sysioModule = {
    PyModuleDef_HEAD_INIT,
    "_sysio",
    NULL,
    -1,
    NULL
};

PyMODINIT_FUNC PyInit__sysio(void) {
    if (PyType_Ready(&FileHandleType) < 0) {
        return NULL;
    }
    PyObject *module = PyModule_Create(&sysioModule);
    if (module == NULL) {
        return NULL;
    }
    Py_INCREF(&FileHandleType);
    if (PyModule_AddObject(module, "FileHandle", (PyObject *)&FileHandleType) < 0) {
        Py_DECREF(&FileHandleType);
        Py_DECREF(module);
        return NULL;
    }
    return module;
}
